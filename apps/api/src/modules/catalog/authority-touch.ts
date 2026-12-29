import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { instancesUpdated } from './events.js';

/**
 * Thứ tự khoá của mọi thao tác trên authority: biểu ghi (theo mã) → khoá đề mục → dòng authority. Người biên mục cũng khoá biểu ghi
 * của mình trước rồi mới tới đề mục (cataloging.service.ts), nên hai bên chờ nhau theo một chiều, không khoá chéo.
 */
export async function lockLinked(tx: Tx, authorityIds: readonly string[], mergeId: string | null = null): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(sql`
    SELECT id FROM catalog.instance
     WHERE id IN (SELECT instance_id FROM catalog.contribution WHERE authority_id = ANY (${authorityIds}::uuid[])
                  UNION SELECT instance_id FROM catalog.instance_subject WHERE authority_id = ANY (${authorityIds}::uuid[])
                  UNION SELECT instance_id FROM catalog.authority_merge_link WHERE merge_id = ${mergeId}::uuid)
     ORDER BY id FOR UPDATE`);
  return rows.map(({ id }) => id);
}

/** Cùng khoá với writeParts: trong lúc giữ, không ai tạo hay gắn đề mục. */
export const lockSubjects = (tx: Tx) =>
  tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${tx.tenantId}:subjects`}, 0))`);

/**
 * Báo những biểu ghi này vừa đổi: tăng version (người đang mở biểu mẫu sẽ được báo xung đột, không ghi đè lại đề mục cũ),
 * updated_at (OAI-PMH from= lấy lại) và phát instance.updated cho biểu ghi đang công khai.
 */
export async function touchList(tx: Tx, instanceIds: readonly string[]): Promise<void> {
  if (instanceIds.length === 0) return;
  await tx.query(sql`
    UPDATE catalog.instance SET version = version + 1, updated_at = now() WHERE id = ANY (${instanceIds}::uuid[])`);
  await instancesUpdated(tx, instanceIds);
}

/** Như touchList, cho mọi biểu ghi đang nối với một authority. Gọi trước khi sửa dòng authority để đúng thứ tự khoá. */
export async function touchInstances(tx: Tx, authorityId: string): Promise<number> {
  const ids = await lockLinked(tx, [authorityId]);
  await touchList(tx, ids);
  return ids.length;
}
