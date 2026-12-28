import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';

const BATCH = 500;

/**
 * Embargo hết hạn thì trạng thái truy cập tự đổi (decide tính theo ngày lúc đọc), nhưng `updated_at` của tài liệu không đổi
 * nên bên thu thập OAI-PMH và chỉ mục tìm kiếm không biết (docs/dac-ta/repo-chuan.md, mục 3.5). Việc nền này chạm `updated_at`
 * của tài liệu vừa qua ngày hết embargo (giờ Việt Nam): trigger `touch_index` của catalog.instance đồng thời xếp tài liệu
 * vào hàng đợi lập chỉ mục. Mỗi tài liệu chỉ bị chạm một lần cho mỗi lần hết hạn, vì sau khi chạm `updated_at` đã sau mốc hết hạn;
 * sửa tài liệu sau đó cũng làm điều kiện sai. Hai worker chạy cùng lúc không giẫm nhau nhờ SKIP LOCKED.
 */
@Injectable()
export class EmbargoRelease {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Trả số tài liệu vừa chạm; 0 là hết việc. */
  @BackgroundJob({ name: 'Báo hết embargo cho OAI và chỉ mục', everyMs: 3_600_000, scope: 'tenant', drain: true })
  release(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(sql`
        WITH due AS (
          SELECT i.tenant_id, i.id FROM catalog.instance i
           WHERE i.visibility = 'public'
             AND EXISTS (
               SELECT FROM access.policy p
                 JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
                WHERE (o.tenant_id, o.instance_id) = (i.tenant_id, i.id) AND p.embargo_until IS NOT NULL
                  AND (p.embargo_until::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') <= now()
                  AND i.updated_at < (p.embargo_until::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
           ORDER BY i.id LIMIT ${BATCH} FOR UPDATE OF i SKIP LOCKED)
        UPDATE catalog.instance i SET updated_at = now() FROM due WHERE (i.tenant_id, i.id) = (due.tenant_id, due.id) RETURNING i.id`);
      return rows.length;
    });
  }
}
