import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, type Cell, type EraseResult } from '../privacy/public/source.js';

export const courseData = declarePersonalData({
  key: 'course',
  label: { vi: 'Lớp học phần của bạn', en: 'Your course sections' },
  purpose: {
    vi: 'Biết bạn học hay dạy lớp nào để hiện giáo trình, học liệu của lớp và cho phép xem tài liệu giữ riêng cho lớp.',
    en: 'Knows which sections you study or teach, to show the course reading lists and allow access to class-only material.',
  },
  keep: {
    vi: 'Theo danh sách lớp nhận từ Quản lý đào tạo: bạn rời lớp thì dòng bị xoá ở lần đồng bộ sau. Không có hạn tự động khác.',
    en: 'Follows the class lists received from the academic system: when you leave a section the row is removed at the next sync. No other automatic expiry.',
  },
  basis: 'service',
  tables: ['course.enrolment'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ code: string; title: Cell; term: string; from: string; to: string; role: string }>(sql`
      SELECT c.code, c.title, s.term, lower(s.valid)::text AS "from", upper(s.valid)::text AS "to", e.role
        FROM course.enrolment e
        JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
        JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
       WHERE e.person_id = ${personId}
       ORDER BY lower(s.valid) DESC, c.code LIMIT ${EXPORT_LIMIT}`);
    return { enrolment: rows };
  },
  erase: async (tx, personId, scope): Promise<EraseResult> => {
    if (scope === 'optional') return { deleted: 0, anonymised: 0, kept: 0 };
    const [{ n }] = (await tx.query<{ n: number }>(sql`
      WITH d AS (DELETE FROM course.enrolment WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as [{ n: number }];
    return { deleted: n, anonymised: 0, kept: 0 };
  },
});
