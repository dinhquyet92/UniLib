import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/**
 * Số sinh viên có tên trong ít nhất một lớp có ngày học rơi vào khoảng này (tính cả hai đầu), mỗi người đếm một lần. Dùng cho báo cáo
 * năm: đếm theo một ngày thì ra 0 khi ngày đó nằm giữa hai học kỳ.
 */
export async function studentsBetween(tx: Tx, from: string, to: string): Promise<number> {
  const [row] = await tx.query<{ n: number }>(sql`
    SELECT count(DISTINCT e.person_id)::int AS n FROM course.enrolment e
      JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
     WHERE e.role = 'student' AND s.valid && daterange(${from}::date, ${to}::date, '[]')`);
  return row?.n ?? 0;
}
