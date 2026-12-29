import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { requestIp } from '../../http/request-context.js';

/** Ghi cùng giao dịch với thay đổi: có thay đổi là có nhật ký, và ngược lại. actorId null: do lệnh hay việc nền làm. */
export async function audit(tx: Tx, actorId: string | null, action: string, resource: string, detail: object): Promise<void> {
  await tx.query(sql`
    INSERT INTO platform.audit_log (actor_kind, actor_id, action, resource, ip, detail)
    VALUES (${actorId === null ? 'system' : 'person'}, ${actorId}, ${action}, ${resource}, ${requestIp()}, ${JSON.stringify(detail)})`);
}

export interface HistoryEntry {
  readonly at: string;
  readonly by: string | null;
  readonly action: string;
  readonly detail: Record<string, unknown>;
}

export const history = (tx: Tx, resource: string, limit: number): Promise<HistoryEntry[]> =>
  tx.query<HistoryEntry & Record<string, unknown>>(sql`
    SELECT a.at, p.full_name AS by, a.action, a.detail
      FROM platform.audit_log a LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (a.tenant_id, a.actor_id)
     WHERE a.resource = ${resource} ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`);
