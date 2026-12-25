import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BODY = 4000;
const MAX_QUOTE = 500;

export interface Section {
  readonly id: string;
  readonly courseCode: string;
  readonly term: string;
}

/**
 * Các lớp người này đang học hay dạy. Đặt app.section_ids cho giao dịch, để RLS cho đọc ghi chú được chia sẻ với các lớp đó.
 */
async function joinSections(tx: Tx, personId: string): Promise<Section[]> {
  const sections = await tx.query<Section & Record<string, unknown>>(sql`
    SELECT DISTINCT s.id, c.code AS "courseCode", s.term
      FROM course.enrolment e
      JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
      JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
     WHERE e.person_id = ${personId} AND s.valid @> (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     ORDER BY 2, 3`);
  await tx.query(sql`SELECT set_config('app.section_ids', ${sections.map((s) => s.id).join(',')}, true)`);
  return sections;
}

/** Ghi chú của bạn đọc. RLS là hàng rào cuối: chỉ chủ nhân, và người cùng lớp với bản đã chia sẻ, đọc được. */
@Injectable()
export class Notes {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(personId: string, objectId: string | undefined) {
    if (objectId !== undefined && !UUID.test(objectId)) throw invalid({ objectId: 'Mã tài liệu không hợp lệ' });
    return this.db.transaction(async (tx) => {
      const sections = await joinSections(tx, personId);
      // Ghi chú của người khác chỉ hiện khi hỏi đúng một tài liệu, và không kèm đoạn trích: người xem có thể
      // không có quyền đọc tài liệu đó.
      const notes = await tx.query(sql`
        SELECT n.id, n.digital_object_id AS "objectId", (n.target ->> 'page')::int AS page, n.body,
               CASE WHEN n.person_id = ${personId} THEN n.target ->> 'quote' END AS quote,
               n.person_id = ${personId} AS mine,
               CASE WHEN n.person_id <> ${personId} THEN p.full_name END AS author,
               n.shared_section_id AS "sectionId", n.updated_at AS "updatedAt",
               CASE WHEN i.visibility = 'public' THEN i.title END AS title, o.label
          FROM engagement.annotation n
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (n.tenant_id, n.digital_object_id)
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
          JOIN iam.person p ON (p.tenant_id, p.id) = (n.tenant_id, n.person_id)
         WHERE ${objectId ?? null}::uuid IS NULL AND n.person_id = ${personId}
            OR n.digital_object_id = ${objectId ?? null}::uuid
         ORDER BY n.digital_object_id, page, n.created_at
         LIMIT 2000`);
      return { notes, sections };
    });
  }

  create(personId: string, body: Raw) {
    const { objectId, page } = body;
    if (typeof objectId !== 'string' || !UUID.test(objectId)) throw invalid({ objectId: 'Mã tài liệu không hợp lệ' });
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100_000) throw invalid({ page: 'Số trang không hợp lệ' });
    const quote = typeof body.quote === 'string' ? body.quote.trim() : '';
    if (quote.length > MAX_QUOTE) throw invalid({ quote: `Đoạn trích tối đa ${MAX_QUOTE} ký tự` });
    const text = bodyOf(body.body);
    const sectionId = sectionOf(body.sectionId);
    return this.db.transaction(async (tx) => {
      await mustBelong(tx, personId, sectionId);
      const [found] = await tx.query(sql`
        SELECT 1 AS found FROM repository.digital_object o
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
         WHERE o.id = ${objectId} AND i.visibility = 'public'`);
      if (!found) throw new NotFoundException('Không có tài liệu này');
      const [note] = await tx.query<{ id: string }>(sql`
        INSERT INTO engagement.annotation (person_id, digital_object_id, target, body, shared_section_id)
        VALUES (${personId}, ${objectId}, ${JSON.stringify({ page, ...(quote && { quote }) })}, ${text}, ${sectionId})
        RETURNING id`);
      return { id: note!.id };
    });
  }

  update(personId: string, id: string, body: Raw) {
    const text = bodyOf(body.body);
    const sectionId = sectionOf(body.sectionId);
    return this.db.transaction(async (tx) => {
      // Giữ nguyên lớp cũ thì không cần còn học lớp đó.
      const [old] = await tx.query<{ sectionId: string | null }>(sql`
        SELECT shared_section_id AS "sectionId" FROM engagement.annotation WHERE id = ${id} AND person_id = ${personId} FOR UPDATE`);
      if (!old) throw new NotFoundException('Không còn ghi chú này');
      if (sectionId !== old.sectionId) await mustBelong(tx, personId, sectionId);
      await tx.query(sql`
        UPDATE engagement.annotation SET body = ${text}, shared_section_id = ${sectionId}, updated_at = now()
         WHERE id = ${id} AND person_id = ${personId}`);
      return { id };
    });
  }

  async remove(personId: string, id: string) {
    const [gone] = await this.db.transaction((tx) =>
      tx.query(sql`DELETE FROM engagement.annotation WHERE id = ${id} AND person_id = ${personId} RETURNING id`));
    if (!gone) throw new NotFoundException('Không còn ghi chú này');
    return { id };
  }
}

function bodyOf(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid({ body: 'Hãy viết nội dung ghi chú' });
  if (text.length > MAX_BODY) throw invalid({ body: `Ghi chú tối đa ${MAX_BODY} ký tự` });
  return text;
}
function sectionOf(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid({ sectionId: 'Lớp không hợp lệ' });
  return value.toLowerCase();
}
async function mustBelong(tx: Tx, personId: string, sectionId: string | null): Promise<void> {
  if (sectionId === null) return;
  const sections = await joinSections(tx, personId);
  if (!sections.some(({ id }) => id === sectionId)) throw invalid({ sectionId: 'Chỉ chia sẻ được với lớp bạn đang học hoặc dạy' });
}
