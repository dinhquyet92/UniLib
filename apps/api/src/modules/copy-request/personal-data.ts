import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso } from '../privacy/public/source.js';

type When = Date | string | null;

/** Yêu cầu bản sao của một bạn đọc. Không trả tên người duyệt; lý do từ chối của thủ thư thì có, vì là câu trả lời gửi bạn. */
export const copyRequestPersonalData = declarePersonalData({
  key: 'copy-request',
  label: { vi: 'Yêu cầu bản sao tài liệu', en: 'Document copy requests' },
  purpose: {
    vi: 'Nhận và xét yêu cầu xin bản sao một tài liệu số đang chờ mở hoặc chỉ dành cho nhóm khác, và cấp lượt tải trong hạn.',
    en: 'Receiving and deciding requests for a copy of a digital document that is embargoed or restricted to other groups, and granting downloads within a deadline.',
  },
  keep: {
    vi: 'Lý do bạn ghi và lý do từ chối được xoá 12 tháng sau ngày có quyết định; phần còn lại (trạng thái, hạn tải) giữ cùng tài khoản. Vé tải xoá một ngày sau khi hết hạn.',
    en: 'The reason you wrote and the decline reason are deleted 12 months after the decision; the rest (status, download deadline) is kept with your account. Download tickets are deleted one day after they expire.',
  },
  basis: 'service',
  tables: ['access.copy_request'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ title: string; label: string; reason: string | null; status: string; declineReason: string | null; validUntil: When; downloadsLeft: number | null; createdAt: When; decidedAt: When }>(sql`
      SELECT i.title, o.label, r.reason, r.status, r.decline_reason AS "declineReason", r.valid_until AS "validUntil",
             r.downloads_left AS "downloadsLeft", r.created_at AS "createdAt", r.decided_at AS "decidedAt"
        FROM access.copy_request r
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (r.tenant_id, r.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
       WHERE r.person_id = ${personId} ORDER BY r.created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      copy_request: rows.map((r) => ({
        title: r.title, file: r.label, reason: r.reason, status: r.status, declineReason: r.declineReason,
        validUntil: iso(r.validUntil), downloadsLeft: r.downloadsLeft, createdAt: iso(r.createdAt), decidedAt: iso(r.decidedAt),
      })),
    };
  },
});
