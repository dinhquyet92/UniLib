import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';

/** Phiên đọc bị xoá sau 30 ngày, nên chỉ tính lại những ngày chắc chắn còn đủ phiên. */
const RECOUNT_DAYS = 28;

/** Gom lượt đọc online vào analytics.reading_daily (docs/dac-ta/analytics.md, mục 2). */
@Injectable()
export class Readings {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Chạy lại bao nhiêu lần cũng ra cùng số, và số chỉ tăng, nên hai worker cùng chạy không sao. */
  @BackgroundJob({ name: 'Gom lượt đọc online', everyMs: 3_600_000, scope: 'tenant' })
  async collect(): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Lấy dư một ngày trước mốc để lượt mở lặp ngay quanh nửa đêm vẫn được nhận ra.
      const counted = await tx.query<{ day: string; objectId: string; requests: number; uniques: number }>(sql`
        WITH opened AS (
          SELECT id, person_id, digital_object_id, started_at,
                 (started_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
                 lag(started_at) OVER (PARTITION BY person_id, digital_object_id ORDER BY started_at) AS previous
            FROM access.read_session
           WHERE started_at >= ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${RECOUNT_DAYS + 1}::int)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        SELECT day::text, digital_object_id AS "objectId",
               count(*) FILTER (WHERE person_id IS NULL OR previous IS NULL OR started_at - previous > interval '30 seconds')::int AS requests,
               count(DISTINCT CASE WHEN person_id IS NULL THEN id::text
                                   ELSE person_id::text || date_trunc('hour', started_at, 'UTC')::text END)::int AS uniques
          FROM opened
         WHERE day >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${RECOUNT_DAYS}::int
         GROUP BY day, digital_object_id`);
      // Một ngày có thể chỉ toàn lượt mở lặp của ngày trước.
      const rows = counted.filter((r) => r.requests > 0);
      if (!rows.length) return;
      await tx.query(sql`
        INSERT INTO analytics.reading_daily AS d (day, digital_object_id, instance_id, requests, unique_requests)
        SELECT x.day, x.object_id, o.instance_id, x.requests, x.uniques
          FROM unnest(${rows.map((r) => r.day)}::date[], ${rows.map((r) => r.objectId)}::uuid[],
                      ${rows.map((r) => r.requests)}::int[], ${rows.map((r) => r.uniques)}::int[]) AS x(day, object_id, requests, uniques)
          JOIN repository.digital_object o ON o.id = x.object_id
        ON CONFLICT (tenant_id, day, digital_object_id) DO UPDATE
           SET requests = greatest(d.requests, EXCLUDED.requests), unique_requests = greatest(d.unique_requests, EXCLUDED.unique_requests)`);
    });
  }
}
