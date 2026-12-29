import { ConflictException, Controller, Get, Inject, NotFoundException, Param, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { today } from '../access/public.js';
import { invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { buildReport } from './counter51/build.js';
import { toJson, toTsv } from './counter51/format.js';
import { isReport, parseRequest } from './counter51/request.js';
import { MAX_MONTHS } from './months.js';

/** Thủ thư tải báo cáo COUNTER 5.1 (docs/dac-ta/bao-quan-thong-ke.md, mục 3.4). Có cả tháng đang chạy, kèm ghi chú 3031. */
@Controller('v1/analytics/counter51')
@Access({ roles: ['analyst'] })
export class Counter51Controller {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get(':report')
  async download(@Param('report') key: string, @Query() query: Record<string, unknown>, @Res() reply: FastifyReply) {
    if (!isReport(key)) throw new NotFoundException();
    const format = query.format ?? 'tsv';
    if (format !== 'json' && format !== 'tsv') throw invalid({ format: 'Chọn json hoặc tsv' });
    const request = parseRequest(key, query, ['format']);
    if ('Code' in request) throw invalid({ begin_date: `Chọn begin_date và end_date dạng 2026-01, tối đa ${MAX_MONTHS} tháng` });
    if (request.to > today().slice(0, 7)) throw invalid({ end_date: 'Không chọn tháng sau tháng này' });
    if (!(await this.features.isOn('analytics'))) throw new ConflictException({ code: 'feature_off', message: 'Tính năng thống kê đang tắt.' });
    const report = await this.db.transaction((tx) => buildReport(tx, key, request, { wholeMonths: false }));
    return reply
      .header('content-type', format === 'json' ? 'application/json; charset=utf-8' : 'text/tab-separated-values; charset=utf-8')
      .header('content-disposition', `attachment; filename="counter-${key}-${request.from}-${request.to}.${format}"`)
      .send(format === 'json' ? JSON.stringify(toJson(report), null, 2) : toTsv(report));
  }
}
