import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { actorOf } from '../catalog/public.js';
import { type FailureState, FixityReport } from './fixity-report.js';

type Raw = Record<string, unknown>;
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

/** Báo cáo toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md, mục 3.7). Cờ `preservation` tắt: GET báo `enabled: false`, thao tác ghi trả 409. */
@Controller('v1/preservation')
@Access({ roles: ['preservation'] })
export class PreservationController {
  constructor(@Inject(FixityReport) private readonly report: FixityReport) {}

  @Get('fixity')
  summary() {
    return this.report.summary();
  }

  @Get('fixity/failures')
  failures(@Query('state') state: string | undefined, @Query('cursor') cursor: string | undefined) {
    return this.report.failures((state || null) as FailureState | null, cursor || null);
  }

  @Get('fixity/failures/export')
  async exportFailures(@Res() reply: Reply) {
    const body = await this.report.exportCsv();
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="toan-ven-tep.csv"').send(body);
  }

  @Post('fixity/files/:id/recheck')
  @HttpCode(200)
  recheck(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.report.recheck(id, actorOf(user));
  }

  @Post('fixity/files/:id/resolve')
  @HttpCode(200)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.report.resolve(id, body ?? {}, actorOf(user));
  }

  @Get('settings')
  settings() {
    return this.report.settings();
  }

  @Put('settings')
  saveSettings(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.report.saveSettings(body ?? {}, actorOf(user));
  }
}
