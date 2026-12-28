import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { today } from '../../access/public.js';

/** 'assistant.question'. Chữ cố định trong mã, không ghép từ dữ liệu người dùng. */
export interface UsageEvent {
  readonly name: `${string}.${string}`;
}

/**
 * Đếm lượt dùng ẩn danh theo ngày (docs/dac-ta/analytics.md, mục 2). Cố ý không nhận mã người hay nội dung.
 * Module dùng: `imports: [AnalyticsModule]` (từ ../analytics/public.js) rồi tiêm `Analytics`.
 */
@Injectable()
export class Analytics {
  constructor(@Inject(Database) private readonly db: Database) {}

  async record({ name }: UsageEvent, count = 1): Promise<void> {
    await this.db.transaction((tx) => tx.query(sql`
      INSERT INTO analytics.usage_daily AS u (day, name, count) VALUES (${today()}, ${name}, ${count})
      ON CONFLICT (tenant_id, day, name) DO UPDATE SET count = u.count + EXCLUDED.count`));
  }
}
