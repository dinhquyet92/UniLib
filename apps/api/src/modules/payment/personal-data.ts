import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso } from '../privacy/public/source.js';

/**
 * Không xuất số tài khoản và mã ngân hàng (là tài khoản nhận tiền của trường), mã giao dịch của ngân hàng, ghi chú xử lý
 * (`note`, `excess_note`) và người nhập, người xử lý: đó là việc của nhân viên.
 */
export const paymentData = declarePersonalData({
  key: 'payment',
  label: { vi: 'Nộp phí bằng chuyển khoản', en: 'Fee payments by bank transfer' },
  purpose: {
    vi: 'Đối soát tiền bạn chuyển với khoản phí bạn nợ: mã nộp phí cố định của bạn và các khoản tiền khớp với mã đó.',
    en: 'Matches the money you transfer with the fees you owe: your fixed payment code and the transfers matched to it.',
  },
  keep: {
    vi: 'Giữ tới khi bạn yêu cầu xoá hoặc rời trường; giao dịch đã ghi vào sổ phí là chứng từ kế toán nên có thể phải giữ lâu hơn. Không có hạn tự động.',
    en: 'Kept until you ask for erasure or leave the school; transfers posted to the fee ledger are accounting records and may have to be kept longer. There is no automatic expiry.',
  },
  basis: 'legal',
  tables: ['payment.reference', 'payment.transaction'],
  export: async (tx, personId) => {
    const reference = await tx.query<{ code: string; createdAt: Date }>(sql`
      SELECT code, created_at AS "createdAt" FROM payment.reference WHERE person_id = ${personId}`);
    const transactions = await tx.query<{
      occurredOn: string; amount: number; posted: number | null; status: string; source: string; content: string; reason: string | null; importedAt: Date;
    }>(sql`
      SELECT occurred_on::text AS "occurredOn", amount::float8 AS amount, posted::float8 AS posted, status, source, content, reason,
             imported_at AS "importedAt"
        FROM payment.transaction WHERE person_id = ${personId}
       ORDER BY occurred_on DESC, imported_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      reference: reference.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
      transaction: transactions.map((r) => ({ ...r, importedAt: iso(r.importedAt) })),
    };
  },
});
