import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { OnlineAccess, today } from '../access/public.js';
import type { Citation, Requirement } from './feed.js';
import { cards } from './reserves.js';

/** Lớp sắp mở trong ngần này ngày cũng hiện, để sinh viên chuẩn bị trước buổi đầu. */
const SOON_DAYS = 14;

/**
 * "Học liệu của tôi": các lớp người gọi đang học hay dạy, mỗi lớp kèm danh mục xếp theo tuần. Chỉ đưa ra biểu ghi
 * đã công bố. Dòng thư viện chưa có, hay chưa được thủ thư xác nhận, chỉ hiện nguyên văn đề cương.
 */
@Injectable()
export class MyCourses {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(OnlineAccess) private readonly online: OnlineAccess,
  ) {}

  async of(personId: string) {
    const day = today();
    const { sections, items, shown } = await this.db.transaction(async (tx) => {
      const sections = await tx.query<{
        sectionId: string; courseId: string; code: string; title: Record<string, string>; term: string; from: string; to: string; roles: string[];
      }>(sql`
        SELECT s.id AS "sectionId", c.id AS "courseId", c.code, c.title, s.term, lower(s.valid)::text AS "from",
               (upper(s.valid) - 1)::text AS "to", array_agg(e.role ORDER BY e.role) AS roles
          FROM course.enrolment e
          JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
          JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
         WHERE e.person_id = ${personId}
           AND (s.valid @> ${day}::date OR lower(s.valid) BETWEEN ${day}::date AND ${day}::date + ${SOON_DAYS}::int)
         GROUP BY s.tenant_id, s.id, c.tenant_id, c.id ORDER BY lower(s.valid), c.code`);
      const items = await tx.query<{
        id: string; courseId: string; sectionId: string | null; requirement: Requirement; week: number | null; locator: string | null;
        citation: Citation | null; instanceId: string | null;
      }>(sql`
        SELECT r.id, r.course_id AS "courseId", r.section_id AS "sectionId", r.requirement, r.week, r.locator, r.citation,
               CASE WHEN i.visibility = 'public' THEN r.instance_id END AS "instanceId"
          FROM course.reading_item r LEFT JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
         WHERE r.course_id = ANY (${[...new Set(sections.map((s) => s.courseId))]}::uuid[])
           AND (r.section_id IS NULL OR r.section_id = ANY (${sections.map((s) => s.sectionId)}::uuid[]))
           AND (r.instance_id IS NULL OR i.visibility = 'public' OR (r.citation IS NOT NULL AND i.id NOT IN (SELECT repository.hidden_instances())))
         ORDER BY r.week NULLS LAST, array_position(ARRAY['textbook','required','recommended'], r.requirement), r.position, r.id`);
      const shown = await cards(tx, items.flatMap((r) => r.instanceId ?? []));
      return { sections, items, shown };
    });
    const card = new Map(shown.map((c) => [c.id, c]));
    const readable = new Set((await this.online.now(shown.map((c) => c.id))).map((o) => o.instanceId));
    return sections.map(({ sectionId, courseId, ...section }) => ({
      ...section,
      teaching: section.roles.some((role) => role !== 'student'),
      items: items
        .filter((r) => r.courseId === courseId && (r.sectionId === null || r.sectionId === sectionId))
        .map(({ instanceId, citation, courseId: _, sectionId: __, ...r }) => {
          const found = instanceId ? card.get(instanceId) : undefined;
          return {
            ...r,
            title: found?.title ?? citation?.title ?? '',
            authors: found?.authors ?? citation?.authors ?? [],
            year: found?.publishedYear ?? citation?.year ?? null,
            instanceId: found?.id ?? null,
            online: found ? readable.has(found.id) : false,
          };
        }),
    }));
  }
}
