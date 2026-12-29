import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { today } from '../access/public.js';

/** Lượt dùng thô bị xoá sau chừng này ngày. */
export const KEEP_DAYS = 35;

/**
 * Gom analytics.usage_event vào item_usage_daily theo quy tắc COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 3.3):
 *   - bỏ robot;
 *   - bấm đúp: cùng người, cùng biểu ghi, cùng loại, cách nhau không quá 30 giây thì chỉ giữ lần sau;
 *   - duy nhất: mỗi người, mỗi biểu ghi, mỗi giờ một lượt, tính trên các lượt còn lại sau khi bỏ bấm đúp.
 */
@Injectable()
export class UsageRollup {
  constructor(@Inject(Database) private readonly db: Database) {}

  /**
   * Chỉ tính lại từ ngày của lần gom trước, nên máy yếu mỗi giờ thường chỉ đọc một ngày; worker nghỉ lâu thì tự tính bù. Chạy lại
   * bao nhiêu lần cũng ra cùng số, và số chỉ tăng (lượt bị bỏ luôn có lượt sau thay), nên hai worker cùng chạy không sao.
   */
  @BackgroundJob({ name: 'Gom lượt dùng COUNTER', everyMs: 3_600_000, scope: 'tenant' })
  async collect(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const day = today();
      // Lùi thêm một giờ vì API có thể ghi trễ khi CSDL nghẽn.
      const [start] = await tx.query<{ from: string }>(sql`
        SELECT greatest(${day}::date - ${KEEP_DAYS}::int,
                        (SELECT ((rolled_at - interval '1 hour') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date FROM analytics.setting_counter))::text AS from`);
      const from = start!.from;
      await tx.query(sql`
        WITH seen AS (
          SELECT instance_id, kind, subject_hash, at,
                 lead(at) OVER (PARTITION BY subject_hash, instance_id, kind ORDER BY at) AS next
            FROM analytics.usage_event
           WHERE NOT bot AND at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        INSERT INTO analytics.item_usage_daily AS d
               (day, instance_id, total_investigations, unique_investigations, total_requests, unique_requests)
        SELECT (at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, instance_id, count(*),
               count(DISTINCT (subject_hash, date_trunc('hour', at, 'UTC'))),
               count(*) FILTER (WHERE kind = 'request'),
               count(DISTINCT (subject_hash, date_trunc('hour', at, 'UTC'))) FILTER (WHERE kind = 'request')
          FROM seen WHERE next IS NULL OR next - at > interval '30 seconds'
         GROUP BY 1, 2
        ON CONFLICT (tenant_id, day, instance_id) DO UPDATE
           SET total_investigations = greatest(d.total_investigations, EXCLUDED.total_investigations),
               unique_investigations = greatest(d.unique_investigations, EXCLUDED.unique_investigations),
               total_requests = greatest(d.total_requests, EXCLUDED.total_requests),
               unique_requests = greatest(d.unique_requests, EXCLUDED.unique_requests)
         WHERE (EXCLUDED.total_investigations, EXCLUDED.unique_investigations, EXCLUDED.total_requests, EXCLUDED.unique_requests)
               IS DISTINCT FROM (d.total_investigations, d.unique_investigations, d.total_requests, d.unique_requests)`);
      await tx.query(sql`
        INSERT INTO analytics.usage_excluded_daily AS d (day, robots)
        SELECT (at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, count(*) FROM analytics.usage_event
         WHERE bot AND at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' GROUP BY 1
        ON CONFLICT (tenant_id, day) DO UPDATE SET robots = greatest(d.robots, EXCLUDED.robots)`);
      await tx.query(sql`
        INSERT INTO analytics.setting_counter AS c (counter_since, rolled_at)
        SELECT least(${day}::date, (min(at) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), now() FROM analytics.usage_event
        ON CONFLICT (tenant_id) DO UPDATE SET rolled_at = EXCLUDED.rolled_at`);
      await tx.query(sql`DELETE FROM analytics.usage_event WHERE at < now() - make_interval(days => ${KEEP_DAYS})`);
      // Hôm qua còn giữ: API có thể đang ghi nốt lượt dùng trước nửa đêm.
      await tx.query(sql`DELETE FROM analytics.usage_key WHERE day < ${day}::date - 1`);
    });
  }
}
