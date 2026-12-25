import type { CourseEvents } from '@unilib/contracts/events/course';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { emitter } from '../events/public/emit.js';

const emit = emitter<CourseEvents>();

/** Báo danh mục học liệu của các học phần vừa đổi, cùng giao dịch với thay đổi. Chỉ kể tài liệu đã công bố: bên nhận là LMS. */
export async function readingListUpdated(tx: Tx, courseIds: readonly string[]): Promise<void> {
  const rows = await tx.query<{ id: string; courseCode: string; instanceIds: string[] }>(sql`
    SELECT c.id, c.code AS "courseCode",
           ARRAY(SELECT i.id FROM course.reading_item r JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
                  WHERE r.course_id = c.id AND i.visibility = 'public' ORDER BY r.position, r.id) AS "instanceIds"
      FROM course.course c WHERE c.id = ANY (${[...new Set(courseIds)]}::uuid[]) ORDER BY c.code`);
  for (const { id, ...data } of rows) await emit(tx, 'vn.edu.unilib.readinglist.updated.v1', `courses/${id}`, data);
}
