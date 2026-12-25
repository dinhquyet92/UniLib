import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import type { Requirement } from '../feed.js';
import { type Holdings, holdingsFor, learnersFor } from '../reserves.js';

export interface CourseCoverage {
  readonly code: string;
  readonly title: string;
  readonly orgUnit: string | null;
  readonly learners: number;
  /** holdings null: dòng đề cương chưa gắn biểu ghi nào trong kho. */
  readonly items: { readonly requirement: Requirement; readonly holdings: Holdings | null }[];
}

/**
 * Cho báo cáo (docs/dac-ta/analytics.md): học phần có lớp đang mở hoặc sắp mở, kèm số người học và số bản của từng
 * dòng học liệu, tính đúng như màn hình học liệu (docs/15, mục 15.6).
 */
export async function courseCoverage(tx: Tx, day: string): Promise<CourseCoverage[]> {
  const courses = await tx.query<{ id: string; code: string; title: string; orgUnit: string | null }>(sql`
    SELECT c.id, c.code, c.title->>'vi' AS title, c.org_unit AS "orgUnit" FROM course.course c
     WHERE EXISTS (SELECT FROM course.section s WHERE s.course_id = c.id AND upper(s.valid) > ${day}::date)
     ORDER BY c.code`);
  const ids = courses.map(({ id }) => id);
  const rows = await tx.query<{ courseId: string; requirement: Requirement; instanceId: string | null }>(sql`
    SELECT course_id AS "courseId", requirement, instance_id AS "instanceId" FROM course.reading_item
     WHERE course_id = ANY (${ids}::uuid[])`);
  const learners = await learnersFor(tx, ids, day);
  const held = await holdingsFor(tx, rows.flatMap((r) => (r.instanceId ? [{ courseId: r.courseId, instanceId: r.instanceId }] : [])), day);
  const items = new Map<string, typeof rows>(ids.map((id) => [id, []]));
  for (const row of rows) items.get(row.courseId)?.push(row);
  return courses.map(({ id, ...course }) => ({
    ...course,
    learners: learners.get(id) ?? 0,
    items: items.get(id)!.map(({ requirement, instanceId }) => ({
      requirement,
      holdings: instanceId ? held.get(`${id}|${instanceId}`) ?? { copies: 0, seats: 0, unlimited: false } : null,
    })),
  }));
}

/** Số sinh viên có tên trong ít nhất một lớp đang mở. Mỗi người đếm một lần. */
export async function enrolledStudents(tx: Tx, day: string): Promise<number> {
  const [row] = await tx.query<{ n: number }>(sql`
    SELECT count(DISTINCT e.person_id)::int AS n FROM course.enrolment e
      JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
     WHERE e.role = 'student' AND s.valid @> ${day}::date`);
  return row?.n ?? 0;
}
