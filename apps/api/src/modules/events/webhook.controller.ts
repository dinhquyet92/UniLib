import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal, RecentAuth } from '../../auth/public.js';
import { declareWebhookEvent } from './public/webhooks.js';
import { Webhooks } from './webhooks.js';

type Raw = Record<string, unknown>;
const ID = new ParseUUIDPipe({ errorHttpStatusCode: 404 });

/** Nơi nhận webhook. Vai trò riêng, vì chọn được nơi nhận là đọc được mã người mượn; quản trị trường không tự có. */
@Controller('v1/webhooks')
@Access({ roles: ['webhook_admin'] })
export class WebhookController {
  constructor(@Inject(Webhooks) private readonly webhooks: Webhooks) {}

  @Get()
  list() {
    return this.webhooks.list();
  }

  @Post()
  @RecentAuth()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.webhooks.create(body ?? {}, user.person!.id);
  }

  @Put(':id')
  @RecentAuth()
  update(@Param('id', ID) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.webhooks.update(id, body ?? {}, user.person!.id);
  }

  @Delete(':id')
  @RecentAuth()
  remove(@Param('id', ID) id: string, @CurrentUser() user: Principal) {
    return this.webhooks.remove(id, user.person!.id);
  }

  @Post(':id/key')
  @RecentAuth()
  @HttpCode(200)
  rotate(@Param('id', ID) id: string, @CurrentUser() user: Principal) {
    return this.webhooks.rotate(id, user.person!.id);
  }

  @Post(':id/ping')
  @HttpCode(200)
  ping(@Param('id', ID) id: string) {
    return this.webhooks.ping(id);
  }

  @Post(':id/replay')
  @HttpCode(200)
  replay(@Param('id', ID) id: string, @CurrentUser() user: Principal) {
    return this.webhooks.replay(id, user.person!.id);
  }
}

/** Các sự kiện có trước khi có webhook. Sự kiện mới thì khai ở module phát ra nó. */
export const WEBHOOK_EVENTS = [
  declareWebhookEvent('vn.edu.unilib.loan.created.v1', 'Cho mượn sách'),
  declareWebhookEvent('vn.edu.unilib.loan.returned.v1', 'Trả sách'),
  declareWebhookEvent('vn.edu.unilib.hold.ready.v1', 'Sách đặt trước đã về'),
  declareWebhookEvent('vn.edu.unilib.fee.assessed.v1', 'Ghi nợ phí'),
  declareWebhookEvent('vn.edu.unilib.fee.settled.v1', 'Thu hoặc miễn phí'),
  declareWebhookEvent('vn.edu.unilib.submission.approved.v1', 'Luận văn được duyệt'),
];
