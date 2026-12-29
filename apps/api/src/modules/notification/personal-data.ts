import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type EraseResult } from '../privacy/public/source.js';

/**
 * Không xuất `data` (số cuốn, hạn trả, trạng thái luận văn... chép từ nghiệp vụ lúc xếp thư), `ref` (mã nội bộ của đối tượng)
 * và `last_error` (lỗi của máy chủ thư, có thể kèm địa chỉ email). Mẫu, trạng thái và thời điểm là đủ để biết đã gửi gì, khi nào.
 */
export const notificationData = declarePersonalData({
  key: 'notification',
  label: { vi: 'Lựa chọn nhận thư và thông báo đã gửi', en: 'Email preferences and notices sent' },
  purpose: {
    vi: 'Nhắc hạn trả, sách đặt trước đã về, luận văn đổi trạng thái qua email, theo lựa chọn của bạn (nhận thư hay không, ngôn ngữ, giờ yên lặng).',
    en: 'Emails you about due dates, reserved books ready and thesis status changes, following your choices (opt-in, language, quiet hours).',
  },
  keep: {
    vi: 'Lựa chọn nhận thư giữ tới khi bạn yêu cầu xoá hoặc rời trường. Thông báo đã gửi tự xoá sau 30 ngày.',
    en: 'Your email preferences are kept until you ask for erasure or leave the school. Notices sent are deleted automatically after 30 days.',
  },
  basis: 'service',
  tables: ['notification.preference', 'notification.message'],
  export: async (tx, personId) => {
    const preference = await tx.query<{ email: boolean; lang: string; quietFrom: string | null; quietTo: string | null }>(sql`
      SELECT email, lang, quiet_from::text AS "quietFrom", quiet_to::text AS "quietTo"
        FROM notification.preference WHERE person_id = ${personId}`);
    const messages = await tx.query<{ template: string; status: string; attempts: number; createdAt: Date; finishedAt: Date | null }>(sql`
      SELECT template, status, attempts, created_at AS "createdAt", finished_at AS "finishedAt"
        FROM notification.message WHERE person_id = ${personId}
       ORDER BY created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      preference,
      message: messages.map((r) => ({ ...r, createdAt: iso(r.createdAt), finishedAt: iso(r.finishedAt) })),
    };
  },
  // 'optional': thông báo đã gửi. 'full': thêm lựa chọn nhận thư.
  erase: async (tx, personId, scope): Promise<EraseResult> => {
    const [{ n: messages }] = (await tx.query<{ n: number }>(sql`
      WITH d AS (DELETE FROM notification.message WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as [{ n: number }];
    let preferences = 0;
    if (scope === 'full') {
      [{ n: preferences }] = (await tx.query<{ n: number }>(sql`
        WITH d AS (DELETE FROM notification.preference WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as [{ n: number }];
    }
    return { deleted: messages + preferences, anonymised: 0, kept: 0 };
  },
});
