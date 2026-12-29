import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { ErmModule } from './erm.module.js';
import { Eresources } from './eresources.js';

type Raw = Record<string, unknown>;

@Controller('v1/eresources')
@Access({ roles: ['eresource_manager'] })
class EresourceController {
  constructor(@Inject(Eresources) private readonly eresources: Eresources) {}

  @Get()
  list() {
    return this.eresources.list();
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.eresources.save(null, body ?? {}, user);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.eresources.save(id, body ?? {}, user);
  }

  @Post(':id/subscriptions')
  subscribe(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.eresources.subscribe(id, body ?? {}, user);
  }

  @Delete('subscriptions/:id')
  unsubscribe(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.eresources.unsubscribe(id, user);
  }

  @Post(':id/usage')
  @HttpCode(200)
  usage(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: Principal) {
    if (!Buffer.isBuffer(body) || !body.length) throw new BadRequestException({ code: 'invalid', message: 'Hãy chọn tệp báo cáo' });
    return this.eresources.importUsage(id, body, user);
  }
}

/** Cơ sở dữ liệu mua (docs/dac-ta/eresource.md). */
@Module({
  imports: [ErmModule],
  controllers: [EresourceController],
  providers: [
    declareWebhookEvent('vn.edu.unilib.eresource.expiring.v1', 'Cơ sở dữ liệu sắp hết hạn'),
    { provide: Eresources, inject: [Database, Features], useFactory: (db: Database, features: Features) => new Eresources(db, features) },
  ],
})
export class EresourceModule {}
