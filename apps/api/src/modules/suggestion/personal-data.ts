import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso } from '../privacy/public/source.js';

/** Đề nghị mua của một bạn đọc. Không trả tên người xử lý; lý do từ chối của thủ thư thì có, vì là câu trả lời gửi bạn. */
export const suggestionPersonalData = declarePersonalData({
  key: 'suggestion',
  label: { vi: 'Đề nghị mua tài liệu', en: 'Purchase suggestions' },
  purpose: {
    vi: 'Nhận và xét đề nghị mua tài liệu của bạn, báo kết quả cho bạn.',
    en: 'Receiving and deciding your suggestions to buy material, and telling you the outcome.',
  },
  keep: {
    vi: 'Giữ cùng tài khoản; bạn có thể rút đề nghị đang chờ. Không có hạn tự động.',
    en: 'Kept with your account; you can withdraw a pending suggestion. There is no automatic expiry.',
  },
  basis: 'service',
  tables: ['acquisition.person_suggestion'],
  export: async (tx, personId) => {
    const rows = await tx.query<{
      kind: string; title: string; author: string | null; publisher: string | null; publishedYear: number | null;
      identifier: string | null; url: string | null; reason: string | null; status: string; declineReason: string | null;
      createdAt: Date; decidedAt: Date | null;
    }>(sql`
      SELECT kind, title, author, publisher, published_year AS "publishedYear", identifier, url, reason, status,
             decline_reason AS "declineReason", created_at AS "createdAt", decided_at AS "decidedAt"
        FROM acquisition.person_suggestion WHERE person_id = ${personId}
       ORDER BY created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return { suggestion: rows.map((r) => ({ ...r, createdAt: iso(r.createdAt), decidedAt: iso(r.decidedAt) })) };
  },
});
