import { sql } from '../../database/sql.js';
import { declarePersonalData, iso } from '../privacy/public/source.js';

export const sisData = declarePersonalData({
  key: 'sis',
  label: { vi: 'Xác nhận không nợ thư viện', en: 'Library clearance status' },
  purpose: {
    vi: 'Báo cho Quản lý đào tạo biết bạn còn hay hết nợ thư viện (để xét tốt nghiệp, ra trường).',
    en: 'Tells the academic system whether you still owe the library (for graduation and leaving the school).',
  },
  keep: {
    vi: 'Giữ tới khi bạn yêu cầu xoá hoặc rời trường. Không có hạn tự động.',
    en: 'Kept until you ask for erasure or leave the school. There is no automatic expiry.',
  },
  basis: 'service',
  tables: ['sis.clearance_state'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ clear: boolean | null; checkedAt: Date }>(sql`
      SELECT clear, checked_at AS "checkedAt" FROM sis.clearance_state WHERE person_id = ${personId}`);
    return { clearance_state: rows.map((r) => ({ ...r, checkedAt: iso(r.checkedAt) })) };
  },
});
