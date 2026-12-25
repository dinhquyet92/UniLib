import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { declareFeature, Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { AcquisitionDesk, currentYear, FEATURE } from './acquisitions.js';
import type { Raw } from './input.js';
import { Acquisitions } from './public/spend.js';

@Controller('v1/acquisitions')
@Access({ roles: ['acquisitions'] })
class AcquisitionController {
  constructor(@Inject(AcquisitionDesk) private readonly desk: AcquisitionDesk) {}

  @Get()
  overview(@Query('year') year: unknown) {
    const wanted = Number(year);
    return this.desk.overview(Number.isInteger(wanted) && wanted >= 2000 && wanted <= 2200 ? wanted : currentYear());
  }

  @Put('budgets/:unit/:year')
  budget(@Param('unit') unit: string, @Param('year') year: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.setBudget(unit, Number(year), body ?? {}, user);
  }

  @Post('requests')
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.create(body ?? {}, user);
  }

  @Post('requests/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.decide(id, 'approve', body ?? {}, user);
  }

  @Post('requests/:id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.decide(id, 'reject', body ?? {}, user);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.decide(id, 'cancel', body ?? {}, user);
  }

  @Post('requests/:id/receipts')
  @HttpCode(200)
  receive(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.receive(id, body ?? {}, user);
  }

  @Post('orders')
  order(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.order(body ?? {}, user);
  }
}

/** Mua bổ sung (docs/dac-ta/acquisition.md). Cờ tính năng ở đây dùng chung với module eresource. */
@Module({
  controllers: [AcquisitionController],
  providers: [
    declareFeature(FEATURE, 'Mua bổ sung và cơ sở dữ liệu mua', 'Đề nghị mua sách theo ngân sách khoa, theo dõi hợp đồng cơ sở dữ liệu và số liệu COUNTER.'),
    declareWebhookEvent('vn.edu.unilib.order.received.v1', 'Sách mua về đã nhận'),
    Acquisitions,
    { provide: AcquisitionDesk, inject: [Database, Features], useFactory: (db: Database, features: Features) => new AcquisitionDesk(db, features) },
  ],
  exports: [Acquisitions],
})
export class AcquisitionModule {}
