/** Giấy phép ghi đè đã được duyệt, do lượt mượn dùng. Việc xin và duyệt ở overrides.ts. */
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { Refusal } from './public/loans.js';

/** Duyệt xong phải mượn trong chừng này giờ. */
export const APPROVAL_HOURS = 2;
/** Chỉ các chặn do tình trạng của bạn đọc; sách không cho mượn, thẻ khoá hay hết hạn thì không ghi đè được. */
export const OVERRIDABLE: ReadonlySet<Refusal> = new Set(['has_debt', 'has_overdue', 'limit_reached']);

export async function permit(tx: Tx, personId: string, itemId: string): Promise<{ id: string; blocks: Set<Refusal> } | null> {
  const [row] = await tx.query<{ id: string; blocks: Refusal[] }>(sql`
    SELECT id, blocks FROM circulation.override
     WHERE person_id = ${personId} AND item_id = ${itemId} AND state = 'approved'
       AND decided_at > now() - make_interval(hours => ${APPROVAL_HOURS}::int)
       FOR UPDATE`);
  return row ? { id: row.id, blocks: new Set(row.blocks) } : null;
}

export const use = (tx: Tx, id: string, loanId: string) =>
  tx.query(sql`UPDATE circulation.override SET state = 'used', loan_id = ${loanId} WHERE id = ${id}`);
