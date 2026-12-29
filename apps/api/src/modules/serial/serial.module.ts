import { Body, Controller, Get, Headers, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access, CurrentUser, MaybeUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { declareFeature, Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { Serials } from './flow.js';
import type { Raw } from './input.js';

@Controller('v1/serials')
class SerialController {
  constructor(@Inject(Serials) private readonly serials: Serials) {}

  @Get('vendors-lite')
  @Access({ roles: ['serials_clerk'] })
  vendors() {
    return this.serials.vendors();
  }

  @Get('journals')
  @Access({ roles: ['serials_clerk'] })
  journals(@Query('q') q: string | undefined) {
    return this.serials.journals(q ?? '');
  }

  @Get('subscriptions')
  @Access({ roles: ['serials_clerk'] })
  list(@CurrentUser() user: Principal, @Query() query: Record<string, string>) {
    return this.serials.list(user, query);
  }

  @Post('subscriptions')
  @Access({ roles: ['serials_clerk'] })
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.create(body ?? {}, user);
  }

  @Get('subscriptions/:id')
  @Access({ roles: ['serials_clerk'] })
  one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.serials.one(id, user);
  }

  @Put('subscriptions/:id')
  @Access({ roles: ['serials_clerk'] })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.update(id, body ?? {}, user);
  }

  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.serials.cancel(id, user);
  }

  @Put('subscriptions/:id/pattern')
  @Access({ roles: ['serials_clerk'] })
  pattern(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.setPattern(id, body ?? {}, user);
  }

  @Post('subscriptions/:id/forecast')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  forecast(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.forecast(id, body ?? {}, user);
  }

  @Get('subscriptions/:id/issues')
  @Access({ roles: ['serials_clerk'] })
  issues(@Param('id', ParseUUIDPipe) id: string, @Query('status') status: string | undefined, @CurrentUser() user: Principal) {
    return this.serials.issues(id, user, status);
  }

  /** Công khai khi có `?public=1` (chỉ khoảng đã nhận). Ngoài ra cần vai trò: kiểm ngay trong `holdings`. */
  @Get('subscriptions/:id/holdings')
  @Access('anyone')
  holdings(@Param('id', ParseUUIDPipe) id: string, @Query('public') isPublic: string | undefined, @MaybeUser() user: Principal | null) {
    return this.serials.holdings(id, user, isPublic === '1');
  }

  @Post('issues/:id/receive')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  receive(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.receive(id, body ?? {}, user);
  }

  @Post('issues/:id/status')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  status(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.mark(id, body ?? {}, user);
  }

  @Post('issues/:id/claim')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  claim(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.claim(id, body ?? {}, user);
  }

  /** JSON, hoặc CSV khi `Accept: text/csv` hay `?format=csv`. */
  @Get('claims')
  @Access({ roles: ['serials_clerk'] })
  async claims(
    @CurrentUser() user: Principal, @Query() query: Record<string, string>,
    @Res({ passthrough: true }) reply: FastifyReply, @Headers('accept') accept: string | undefined,
  ) {
    if (query.format === 'csv' || accept?.includes('text/csv')) {
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="doi-so.csv"');
      return this.serials.claimsCsv(user, query);
    }
    return this.serials.claims(user, query);
  }

  @Get('subscriptions/:id/bindings')
  @Access({ roles: ['serials_clerk'] })
  bindings(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.serials.bindings(id, user);
  }

  @Post('subscriptions/:id/bindings')
  @Access({ roles: ['serials_clerk'] })
  openBinding(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.openBinding(id, body ?? {}, user);
  }

  @Post('subscriptions/:id/bindings/:binding/send')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  send(@Param('id', ParseUUIDPipe) id: string, @Param('binding', ParseUUIDPipe) binding: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.sendBinding(id, binding, body ?? {}, user);
  }

  @Post('subscriptions/:id/bindings/:binding/return')
  @HttpCode(200)
  @Access({ roles: ['serials_clerk'] })
  giveBack(@Param('id', ParseUUIDPipe) id: string, @Param('binding', ParseUUIDPipe) binding: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.serials.returnBinding(id, binding, body ?? {}, user);
  }
}

/** Tạp chí định kỳ (docs/dac-ta/serials-bo-sung.md). Cờ `serials` mặc định tắt. */
@Module({
  controllers: [SerialController],
  providers: [
    declareFeature('serials', 'Tạp chí định kỳ', 'Đăng ký tạp chí, dự báo và nhận từng số, đòi số thiếu, đóng tập, holdings.'),
    declareWebhookEvent('vn.edu.unilib.serial.issue_late.v1', 'Số tạp chí chậm'),
    declareWebhookEvent('vn.edu.unilib.serial.issue_arrived.v1', 'Đã nhận một số tạp chí'),
    { provide: Serials, inject: [Database, Features], useFactory: (db: Database, features: Features) => new Serials(db, features) },
  ],
})
export class SerialModule {}
