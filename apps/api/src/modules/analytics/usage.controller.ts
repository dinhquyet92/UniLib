import { Controller, Get, Inject, Query } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { today } from '../access/public.js';
import { invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { addMonths, isMonth, MAX_MONTHS, monthCount } from './months.js';
import { type Group, GROUPS, usageReport } from './usage-report.js';

/** Màn hình Thống kê lượt tải (docs/dac-ta/bao-quan-thong-ke.md, mục 3.7). */
@Controller('v1/analytics/usage')
@Access({ roles: ['analyst'] })
export class UsageController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async report(@Query('from') from: unknown, @Query('to') to: unknown, @Query('group') group: unknown) {
    const now = today().slice(0, 7);
    const last = to ?? now;
    if (!isMonth(last) || last > now) throw invalid({ to: 'Chọn tháng dạng 2026-01, không sau tháng này' });
    const first = from ?? addMonths(last, -11);
    if (!isMonth(first) || monthCount(first, last) < 1) throw invalid({ from: 'Chọn tháng dạng 2026-01, không sau tháng cuối' });
    if (monthCount(first, last) > MAX_MONTHS) throw invalid({ from: `Xem tối đa ${MAX_MONTHS} tháng một lần` });
    const by = group ?? 'month';
    if (!GROUPS.includes(by as Group)) throw invalid({ group: 'Nhóm theo month, collection hoặc type' });
    if (!(await this.features.isOn('analytics'))) return { enabled: false };
    return { enabled: true, ...(await this.db.transaction((tx) => usageReport(tx, first, last, by as Group))) };
  }
}
