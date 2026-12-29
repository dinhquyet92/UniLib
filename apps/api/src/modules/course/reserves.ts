import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { actorOf, audit, invalid, normalizeIsbn } from '../catalog/public.js';
import { csvCell, fold } from './csv.js';
import type { Citation, Requirement } from './feed.js';
import { readingListUpdated } from './reading-events.js';
import { matchCitation } from './matching.js';

/**
 * Bản cần có trên 1.000 người học. Giả định chờ đối chiếu văn bản gốc (docs/15, mục 15.6); để đây cho tới
 * khi có màn hình cấu hình theo trường. Tài liệu tham khảo không xét.
 */
export const COPIES_PER_THOUSAND: Readonly<Record<Requirement, number>> = { textbook: 50, required: 20, recommended: 0 };

export type ItemState = 'found' | 'suggested' | 'missing';
export interface Card {
  readonly id: string;
  readonly title: string;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly visibility: string;
  readonly isbn: string[];
}
export interface Holdings {
  readonly copies: number;
  readonly seats: number;
  /** Có bản số đọc online không giới hạn số người. */
  readonly unlimited: boolean;
}

const PAGE = 50;
const STATUS_FILTERS = ['missing', 'suggested', 'short'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const isStatusFilter = (value: string): value is StatusFilter => (STATUS_FILTERS as readonly string[]).includes(value);

/** Cần bao nhiêu bản. null: không xét (tài liệu tham khảo, hay chưa có người học). */
export function needed(requirement: Requirement, learners: number): number | null {
  const rate = COPIES_PER_THOUSAND[requirement];
  if (!rate || learners <= 0) return null;
  return Math.max(1, Math.ceil((learners * rate) / 1000));
}
export const isShort = (need: number | null, h: Holdings | null) => need !== null && h !== null && !h.unlimited && h.copies + h.seats < need;

/** Việc của thủ thư học liệu (docs/15, mục 15.7). Vai trò xét ở controller. */
@Injectable()
export class CourseReserves {
  constructor(@Inject(Database) private readonly db: Database) {}

  async list(q: string, status: StatusFilter | null, page: number) {
    const day = today();
    const pattern = `%${fold(q).replace(/[%_\\]/g, '')}%`;
    const rows = await this.db.transaction((tx) =>
      tx.query<{ id: string; code: string; title: Record<string, string>; orgUnit: string | null; sections: number }>(sql`
        SELECT c.id, c.code, c.title, c.org_unit AS "orgUnit",
               (SELECT count(*)::int FROM course.section s WHERE s.course_id = c.id AND upper(s.valid) > ${day}::date) AS sections
          FROM course.course c
         WHERE ${q} = '' OR lower(c.code) LIKE lower(${pattern}) OR lower(public.unaccent(c.title->>'vi')) LIKE ${pattern}
         ORDER BY (SELECT max(upper(s.valid)) FROM course.section s WHERE s.course_id = c.id) DESC NULLS LAST, c.code
         LIMIT 2000`),
    );
    const learners = await this.db.transaction((tx) => learnersFor(tx, rows.map(({ id }) => id), day));
    const stats = await this.stats(rows.map((r) => ({ id: r.id, learners: learners.get(r.id) ?? 0 })), day);
    const all = rows
      .map((row) => ({ ...row, learners: learners.get(row.id) ?? 0, ...stats.get(row.id)! }))
      .filter((row) => !status || (status === 'missing' ? row.missing : status === 'suggested' ? row.suggested : row.short) > 0);
    return { courses: all.slice((page - 1) * PAGE, page * PAGE), total: all.length, more: all.length > page * PAGE };
  }

  async detail(id: string) {
    const day = today();
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query<{ id: string; code: string; title: Record<string, string>; orgUnit: string | null; syncedAt: string | null }>(sql`
        SELECT c.id, c.code, c.title, c.org_unit AS "orgUnit", c.synced_at AS "syncedAt" FROM course.course c WHERE c.id = ${id}`);
      if (!found) throw new NotFoundException();
      const course = { ...found, learners: (await learnersFor(tx, [id], day)).get(id) ?? 0 };
      const sections = await tx.query(sql`
        SELECT s.external_id AS code, s.term, lower(s.valid)::text AS "from", (upper(s.valid) - 1)::text AS "to",
               s.planned_size AS "plannedSize", s.valid @> ${day}::date AS current, upper(s.valid) > ${day}::date AS live,
               (SELECT count(*)::int FROM course.enrolment e WHERE e.section_id = s.id AND e.role = 'student') AS students,
               ARRAY(SELECT p.full_name FROM course.enrolment e JOIN iam.person p ON (p.tenant_id, p.id) = (e.tenant_id, e.person_id)
                      WHERE e.section_id = s.id AND e.role = 'teacher' ORDER BY p.full_name) AS teachers
          FROM course.section s WHERE s.course_id = ${id} ORDER BY lower(s.valid) DESC, s.external_id`);
      return { ...course, sections, items: await this.items(tx, id, course.learners, day) };
    });
  }

  /** Xác nhận gợi ý, chọn biểu ghi khác, hoặc báo gợi ý không đúng. */
  async match(itemId: string, body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
    return this.db.transaction(async (tx) => {
      const [item] = await tx.query<{ id: string; courseId: string; instanceId: string | null; suggestedId: string | null; hasCitation: boolean }>(sql`
        SELECT id, course_id AS "courseId", instance_id AS "instanceId", suggested_id AS "suggestedId", citation IS NOT NULL AS "hasCitation"
          FROM course.reading_item WHERE id = ${itemId} FOR UPDATE`);
      if (!item) throw new NotFoundException();
      if ('reject' in body) {
        if (!uuid(body.reject)) throw invalid({ reject: 'Mã biểu ghi không hợp lệ' });
        if (body.reject !== item.suggestedId && body.reject !== item.instanceId) {
          throw new ConflictException({ code: 'stale', message: 'Dòng này vừa được người khác đổi. Hãy tải lại trang.' });
        }
        if (!item.hasCitation) throw invalid({ reject: 'Dòng do giảng viên thêm, không có nguyên văn đề cương để giữ lại' });
        await tx.query(sql`
          UPDATE course.reading_item SET suggested_id = NULL, instance_id = NULL, matched_by = NULL, updated_at = now(),
                 rejected_ids = array_append(rejected_ids, ${body.reject}::uuid)
           WHERE id = ${itemId}`);
        await audit(tx, actor, 'course.reading.reject', itemId, { instanceId: body.reject });
        if (item.instanceId) await readingListUpdated(tx, [item.courseId]);
      } else {
        if (!uuid(body.instanceId)) throw invalid({ instanceId: 'Hãy chọn một biểu ghi' });
        try {
          await tx.query(sql`
            UPDATE course.reading_item SET instance_id = ${body.instanceId}, matched_by = 'librarian', suggested_id = NULL,
                   rejected_ids = array_remove(rejected_ids, ${body.instanceId}::uuid), updated_at = now()
             WHERE id = ${itemId}`);
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code === '23505') throw new ConflictException({ code: 'duplicate', message: 'Biểu ghi này đã có ở một dòng khác của học phần.' });
          if (code === '23503') throw invalid({ instanceId: 'Không còn biểu ghi này' });
          throw error;
        }
        await audit(tx, actor, 'course.reading.match', itemId, { instanceId: body.instanceId, before: item.instanceId });
        if (body.instanceId !== item.instanceId) await readingListUpdated(tx, [item.courseId]);
      }
      const day = today();
      const learners = (await learnersFor(tx, [item.courseId], day)).get(item.courseId) ?? 0;
      return (await this.items(tx, item.courseId, learners, day)).find(({ id }) => id === itemId);
    });
  }

  /** Đối chiếu lại các dòng chưa gắn biểu ghi, sau khi biên mục thêm sách. Dòng đã gắn giữ nguyên. */
  async rematch(courseId: string, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string; citation: Citation; rejected: string[]; suggestedId: string | null }>(sql`
        SELECT id, citation, rejected_ids AS rejected, suggested_id AS "suggestedId" FROM course.reading_item
         WHERE course_id = ${courseId} AND instance_id IS NULL ORDER BY position, id FOR UPDATE`);
      const taken = new Set((await tx.query<{ id: string }>(sql`
        SELECT instance_id AS id FROM course.reading_item WHERE course_id = ${courseId} AND instance_id IS NOT NULL`)).map(({ id }) => id));
      let found = 0;
      let suggested = 0;
      for (const row of rows) {
        const match = await matchCitation(tx, row.citation, { rejected: row.rejected, taken });
        if (match.kind === 'found') {
          taken.add(match.instanceId);
          found++;
          await tx.query(sql`UPDATE course.reading_item SET instance_id = ${match.instanceId}, matched_by = 'isbn', suggested_id = NULL, updated_at = now() WHERE id = ${row.id}`);
        } else {
          const next = match.kind === 'suggested' ? match.instanceId : null;
          if (next) suggested++;
          if (next !== row.suggestedId) await tx.query(sql`UPDATE course.reading_item SET suggested_id = ${next}, updated_at = now() WHERE id = ${row.id}`);
        }
      }
      if (found) await readingListUpdated(tx, [courseId]);
      await audit(tx, actor, 'course.reading.rematch', courseId, { checked: rows.length, found, suggested });
      return { checked: rows.length, found, suggested, missing: rows.length - found - suggested };
    });
  }

  /** Tìm biểu ghi để chọn tay, kể cả bản nháp. */
  records(q: string) {
    const isbn = normalizeIsbn(q);
    const words = fold(q).match(/[a-z0-9]+/g) ?? [];
    if (!isbn && !words.length) return Promise.resolve([]);
    const patterns = words.map((word) => `%${word}%`);
    return this.db.transaction(async (tx) => {
      const ids = await tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.instance i
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND (id IN (SELECT instance_id FROM catalog.identifier WHERE scheme = 'isbn' AND value = ${isbn ?? ''})
            OR (${patterns.length} > 0 AND (lower(public.unaccent(title)) LIKE ALL (${patterns})
                OR id IN (SELECT instance_id FROM catalog.contribution WHERE lower(public.unaccent(display_name)) LIKE ALL (${patterns})))))
         ORDER BY length(title), id DESC LIMIT 10`);
      return cards(tx, ids.map(({ id }) => id));
    });
  }

  /** Danh sách chưa có, để bổ sung. UTF-8 có BOM để Excel mở đúng dấu. */
  async missing(courseId: string | null): Promise<string> {
    const day = today();
    const { rows, learners } = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ courseId: string; code: string; title: string; requirement: string; week: number | null; citation: Citation }>(sql`
        SELECT c.id AS "courseId", c.code, c.title->>'vi' AS title, r.requirement, r.week, r.citation
          FROM course.reading_item r JOIN course.course c ON (c.tenant_id, c.id) = (r.tenant_id, r.course_id)
         WHERE r.instance_id IS NULL AND (${courseId}::uuid IS NULL OR c.id = ${courseId})
         ORDER BY c.code, array_position(ARRAY['textbook','required','recommended'], r.requirement), r.week NULLS LAST, r.position`);
      return { rows, learners: await learnersFor(tx, [...new Set(rows.map((r) => r.courseId))], day) };
    });
    const head = ['Mã học phần', 'Tên học phần', 'Số người học', 'Loại', 'Tuần', 'Nhan đề', 'Tác giả', 'Năm', 'Nhà xuất bản', 'ISBN'];
    const kinds: Record<string, string> = { textbook: 'Giáo trình', required: 'Bắt buộc', recommended: 'Tham khảo' };
    const body = rows.map((r) => [
      r.code, r.title, learners.get(r.courseId) ?? 0, kinds[r.requirement] ?? r.requirement, r.week, r.citation.title,
      r.citation.authors.join('; '), r.citation.year, r.citation.publisher, r.citation.isbn.join('; '),
    ]);
    return `\ufeff${[head, ...body].map((row) => row.map((cell) => csvCell(cell ?? null)).join(',')).join('\r\n')}\r\n`;
  }

  /** Số tài liệu theo từng kết quả và số tài liệu thiếu bản, cho nhiều học phần một lượt. */
  private async stats(courses: readonly { id: string; learners: number }[], day: string) {
    const out = new Map(courses.map(({ id }) => [id, { found: 0, suggested: 0, missing: 0, short: 0 }]));
    if (!courses.length) return out;
    const { rows, holdings } = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ courseId: string; requirement: Requirement; instanceId: string | null; suggestedId: string | null }>(sql`
        SELECT r.course_id AS "courseId", r.requirement, r.instance_id AS "instanceId", r.suggested_id AS "suggestedId"
          FROM course.reading_item r WHERE r.course_id = ANY (${courses.map(({ id }) => id)}::uuid[])`);
      return { rows, holdings: await holdingsFor(tx, rows.flatMap((r) => (r.instanceId ? [{ courseId: r.courseId, instanceId: r.instanceId }] : [])), day) };
    });
    const learners = new Map(courses.map(({ id, learners: n }) => [id, n]));
    for (const row of rows) {
      const entry = out.get(row.courseId)!;
      if (row.instanceId) {
        entry.found++;
        const held = holdings.get(`${row.courseId}|${row.instanceId}`) ?? null;
        if (isShort(needed(row.requirement, learners.get(row.courseId) ?? 0), held)) entry.short++;
      } else if (row.suggestedId) entry.suggested++;
      else entry.missing++;
    }
    return out;
  }

  private async items(tx: Tx, courseId: string, learners: number, day: string) {
    const rows = await tx.query<{
      id: string; requirement: Requirement; week: number | null; locator: string | null; position: number; citation: Citation | null;
      instanceId: string | null; suggestedId: string | null; matchedBy: string | null; updatedAt: string;
    }>(sql`
      SELECT r.id, r.requirement, r.week, r.locator, r.position, r.citation, r.instance_id AS "instanceId",
             r.suggested_id AS "suggestedId", r.matched_by AS "matchedBy", r.updated_at AS "updatedAt"
        FROM course.reading_item r
       WHERE r.course_id = ${courseId}
       ORDER BY r.week NULLS LAST, array_position(ARRAY['textbook','required','recommended'], r.requirement), r.position, r.id`);
    const byId = new Map((await cards(tx, rows.flatMap((r) => [r.instanceId ?? [], r.suggestedId ?? []].flat()))).map((c) => [c.id, c]));
    const held = await holdingsFor(tx, rows.flatMap((r) => (r.instanceId ? [{ courseId, instanceId: r.instanceId }] : [])), day);
    return rows.map(({ instanceId, suggestedId, ...row }) => {
      const holdings = instanceId ? held.get(`${courseId}|${instanceId}`) ?? { copies: 0, seats: 0, unlimited: false } : null;
      const need = instanceId ? needed(row.requirement, learners) : null;
      return {
        ...row,
        state: (instanceId ? 'found' : suggestedId ? 'suggested' : 'missing') as ItemState,
        instance: instanceId ? byId.get(instanceId) ?? null : null,
        suggestion: suggestedId ? byId.get(suggestedId) ?? null : null,
        holdings,
        need,
        short: isShort(need, holdings),
      };
    });
  }
}

/** Số người học của từng học phần: lớp đang mở hoặc sắp mở; lớp chưa có danh sách thì lấy sĩ số dự kiến. */
export async function learnersFor(tx: Tx, courseIds: readonly string[], day: string): Promise<Map<string, number>> {
  if (!courseIds.length) return new Map();
  const rows = await tx.query<{ id: string; n: number }>(sql`
    SELECT s.course_id AS id,
           sum(coalesce(nullif((SELECT count(*) FROM course.enrolment e WHERE e.section_id = s.id AND e.role = 'student'), 0),
                        s.planned_size, 0))::int AS n
      FROM course.section s WHERE s.course_id = ANY (${courseIds}::uuid[]) AND upper(s.valid) > ${day}::date
     GROUP BY s.course_id`);
  return new Map(rows.map(({ id, n }) => [id, n]));
}

/**
 * Số bản của từng tài liệu trong từng học phần: bản in đang lưu hành, và chỗ đọc đồng thời của bản số đọc được
 * hôm nay. Bản số chỉ đọc tại thư viện không tính; bản số giới hạn cho học phần khác không tính. Khoá: "học phần|biểu ghi".
 */
export async function holdingsFor(tx: Tx, pairs: readonly { courseId: string; instanceId: string }[], day: string): Promise<Map<string, Holdings>> {
  if (!pairs.length) return new Map();
  const rows = await tx.query<Holdings & { courseId: string; instanceId: string }>(sql`
    SELECT x.course_id AS "courseId", x.instance_id AS "instanceId",
           (SELECT count(*)::int FROM catalog.item t WHERE t.instance_id = x.instance_id AND t.condition = 'normal') AS copies,
           coalesce(sum(l.concurrent_limit), 0)::int AS seats,
           coalesce(bool_or(l.id IS NOT NULL AND l.concurrent_limit IS NULL), false) AS unlimited
      FROM unnest(${pairs.map((p) => p.courseId)}::uuid[], ${pairs.map((p) => p.instanceId)}::uuid[]) AS x(course_id, instance_id)
      LEFT JOIN access.online_object o ON o.instance_id = x.instance_id AND o.ready @> ${day}::date
      LEFT JOIN access.policy p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.digital_object_id)
                               AND NOT p.onsite_only AND (p.course_ids IS NULL OR x.course_id = ANY (p.course_ids))
      LEFT JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
     GROUP BY x.course_id, x.instance_id`);
  return new Map(rows.map(({ courseId, instanceId, ...h }) => [`${courseId}|${instanceId}`, h]));
}

export async function cards(tx: Tx, ids: readonly string[]): Promise<Card[]> {
  if (!ids.length) return [];
  const rows = await tx.query<Card>(sql`
    SELECT i.id, repository.shown_title(i.tenant_id, i.id, i.title) AS title, i.published_year AS "publishedYear", i.visibility,
           ARRAY(SELECT display_name FROM catalog.contribution c
                  WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND c.role = 'author' ORDER BY position) AS authors,
           ARRAY(SELECT value FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id AND d.scheme = 'isbn') AS isbn
      FROM catalog.instance i WHERE i.id = ANY (${[...new Set(ids)]}::uuid[])`);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
