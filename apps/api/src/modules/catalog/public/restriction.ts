import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../audit.js';
import { instanceEvent } from '../events.js';

/**
 * Rút biểu ghi khỏi công khai vì bị ẩn (hạn chế công bố). Khác nút rút ở biên mục: không đòi hết bản in hay lượt mượn, vì
 * đây là việc phải làm ngay. Biểu ghi chưa công khai thì giữ nguyên. Trả về true nếu vừa rút.
 */
export async function withdrawRestricted(tx: Tx, instanceId: string, actorId: string): Promise<boolean> {
  await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} FOR UPDATE`);
  const [row] = await tx.query(sql`
    UPDATE catalog.instance SET visibility = 'withdrawn', version = version + 1, updated_at = now()
     WHERE id = ${instanceId} AND visibility = 'public' RETURNING id`);
  if (!row) return false;
  await instanceEvent(tx, 'withdrawn', instanceId);
  await audit(tx, actorId, 'catalog.instance.withdraw', instanceId, { from: 'restriction' });
  return true;
}
