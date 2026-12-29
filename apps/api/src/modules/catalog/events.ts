import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';

/**
 * Sự kiện biểu ghi ra ngoài biên mục (docs/04, mục 4.6), ghi cùng giao dịch với thay đổi. Chỉ mang mã: bên nhận
 * đọc lại dữ liệu qua API, nên quyền xem luôn được kiểm ở đó.
 * 'updated' chỉ phát khi biểu ghi đang công khai; sửa biểu ghi nháp hay đã rút thì không ai ngoài cần biết.
 */
export async function instanceEvent(tx: Tx, what: 'published' | 'updated' | 'withdrawn', instanceId: string): Promise<void> {
  await tx.query(sql`
    INSERT INTO platform.outbox (type, subject, data)
    SELECT ${`vn.edu.unilib.instance.${what}.v1`}, 'instances/' || id, jsonb_build_object('instanceId', id)
      FROM catalog.instance
     WHERE id = ${instanceId} AND (${what} <> 'updated' OR visibility = 'public')`);
}

/** Như instanceEvent 'updated', cho nhiều biểu ghi một lúc: thao tác hàng loạt không ghi từng dòng một. */
export async function instancesUpdated(tx: Tx, instanceIds: readonly string[]): Promise<void> {
  if (instanceIds.length === 0) return;
  await tx.query(sql`
    INSERT INTO platform.outbox (type, subject, data)
    SELECT 'vn.edu.unilib.instance.updated.v1', 'instances/' || id, jsonb_build_object('instanceId', id)
      FROM catalog.instance WHERE id = ANY (${instanceIds}::uuid[]) AND visibility = 'public' ORDER BY id`);
}
