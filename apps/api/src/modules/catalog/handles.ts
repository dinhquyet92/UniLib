import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';

const BATCH = 200;

/**
 * Cấp liên kết cố định khi công bố lần đầu. Đã có thì giữ nguyên, kể cả sau khi gỡ rồi công bố lại.
 * Bên gọi đang khoá biểu ghi. Trường chưa có tiền tố handle thì chưa cấp; Handles.fill cấp bù sau.
 */
export async function assignHandle(tx: Tx, instanceId: string): Promise<void> {
  await tx.query(sql`
    INSERT INTO catalog.identifier (instance_id, scheme, value)
    SELECT ${instanceId}, 'handle', handle_prefix || '/' || catalog.next_handle_suffix() FROM tenancy.my_tenant
     WHERE handle_prefix IS NOT NULL
       AND NOT EXISTS (SELECT FROM catalog.identifier WHERE instance_id = ${instanceId} AND scheme = 'handle')`);
}

export class Handles {
  constructor(private readonly db: Database) {}

  /**
   * Cấp bù cho tài liệu công bố trước khi trường có tiền tố. Trả về số tài liệu đã cấp; 0 là hết việc.
   * Mỗi lô một giao dịch ngắn vì bộ đếm bị khoá tới hết giao dịch. Tài liệu đang có người sửa thì để lượt sau.
   */
  @BackgroundJob({ name: 'Cấp bù handle', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  fill(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [school] = await tx.query(sql`SELECT 1 AS ok FROM tenancy.my_tenant WHERE handle_prefix IS NOT NULL`);
      if (!school) return 0;
      const rows = await tx.query(sql`
        WITH todo AS (
          SELECT id FROM catalog.instance i
           WHERE visibility = 'public'
             AND NOT EXISTS (SELECT FROM catalog.identifier d
                              WHERE (d.tenant_id, d.instance_id) = (i.tenant_id, i.id) AND d.scheme = 'handle')
           ORDER BY first_public_at, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        INSERT INTO catalog.identifier (instance_id, scheme, value)
        SELECT todo.id, 'handle', handle_prefix || '/' || catalog.next_handle_suffix() FROM todo, tenancy.my_tenant
        RETURNING instance_id`);
      return rows.length;
    });
  }
}
