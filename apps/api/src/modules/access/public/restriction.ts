import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

export { isRestricted } from '../policies.js';

/**
 * Đóng quyền đọc mọi tài liệu số của một biểu ghi, trong giao dịch đang mở của bên đặt hạn chế công bố (modules/repository).
 * Bỏ luôn quyền đọc thử và đóng phiên đang đọc. Trả về số tài liệu vừa đóng. Không giới hạn nào ở đây tự mở lại.
 */
export async function closeReading(tx: Tx, instanceId: string): Promise<number> {
  await tx.query(sql`SELECT 1 FROM repository.digital_object WHERE instance_id = ${instanceId} ORDER BY id FOR UPDATE`);
  const closed = await tx.query(sql`
    UPDATE access.policy SET level = 'closed', version = version + 1
     WHERE level <> 'closed' AND digital_object_id IN (SELECT id FROM repository.digital_object WHERE instance_id = ${instanceId})
    RETURNING digital_object_id`);
  await tx.query(sql`DELETE FROM access.review_grant WHERE instance_id = ${instanceId}`);
  await tx.query(sql`
    UPDATE access.read_session SET closed_at = now()
     WHERE closed_at IS NULL AND digital_object_id IN (SELECT id FROM repository.digital_object WHERE instance_id = ${instanceId})`);
  return closed.length;
}
