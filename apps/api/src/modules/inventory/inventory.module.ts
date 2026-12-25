import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { Stocktake } from './stocktake.js';

type Raw = Record<string, unknown>;

@Controller('v1/inventory/sessions')
@Access({ roles: ['inventory_clerk'] })
class InventoryController {
  constructor(@Inject(Stocktake) private readonly stocktake: Stocktake) {}

  @Get()
  list(@CurrentUser() user: Principal) {
    return this.stocktake.list(user);
  }

  @Post()
  open(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.stocktake.open(body ?? {}, user);
  }

  @Get(':id')
  view(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.stocktake.view(id, user);
  }

  @Post(':id/scans')
  @HttpCode(200)
  scan(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.stocktake.scan(id, body ?? {}, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.stocktake.close(id, user);
  }

  @Delete(':id')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.stocktake.cancel(id, user);
  }

  @Get(':id/export')
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="kiem-ke.csv"')
  export(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.stocktake.export(id, user);
  }
}

/** Kiểm kê kho (docs/dac-ta/inventory.md, mục 5). */
@Module({
  controllers: [InventoryController],
  providers: [Stocktake, declareWebhookEvent('vn.edu.unilib.inventory.discrepancy.v1', 'Kiểm kê có chênh lệch')],
})
export class InventoryModule {}
