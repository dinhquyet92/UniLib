import { Body, Controller, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Access, CurrentUser, MaybeUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { ClientIp } from '../../http/client-ip.js';
import { AccessModule } from '../access/public.js';
import { COPY_FEATURE, CopyAccess } from '../access/public/copy.js';
import { actorOf } from '../catalog/public.js';
import { declareFeature } from '../events/public/features.js';
import { copyRequestPersonalData } from './personal-data.js';
import { Notifier } from '../notification/public/notify.js';
import { CopyRequests, type Tab, TABS } from './copy-requests.js';
import { TEMPLATES } from './templates.js';

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Yêu cầu bản sao của bạn đọc. */
@Controller('v1/copy-requests')
class CopyRequestController {
  constructor(
    @Inject(CopyRequests) private readonly requests: CopyRequests,
    @Inject(ClientIp) private readonly clientIp: ClientIp,
  ) {}

  @Get()
  @Access('member')
  @Header('cache-control', 'no-store')
  mine(@CurrentUser() user: Principal) {
    return this.requests.mine(actorOf(user));
  }

  /** Nút ở trang tài liệu. Khách cũng hỏi được, để biết có nên mời đăng nhập. */
  @Get('options/:instanceId')
  @Access('anyone')
  @Header('cache-control', 'no-store')
  async options(@Param('instanceId', ParseUUIDPipe) instanceId: string, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    return { files: await this.requests.options(instanceId, this.reader(user, request)) };
  }

  @Post()
  @Access('member')
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal, @Req() request: FastifyRequest) {
    return this.requests.create(actorOf(user), this.reader(user, request), body ?? {});
  }

  @Post(':id/start')
  @HttpCode(200)
  @Access('member')
  @Header('cache-control', 'no-store')
  start(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.start(actorOf(user), id, body?.device);
  }

  private reader(principal: Principal | null, request: FastifyRequest) {
    return { principal, ip: this.clientIp.of(request.socket.remoteAddress, request.headers['x-forwarded-for']) };
  }
}

/** Hộp thư của thủ thư kho số. */
@Controller('v1/admin/copy-requests')
@Access({ roles: ['repository_manager'] })
class CopyInboxController {
  constructor(@Inject(CopyRequests) private readonly requests: CopyRequests) {}

  @Get()
  @Header('cache-control', 'no-store')
  list(@Query('state') state?: string, @Query('after') after?: string) {
    const tab = TABS.find((name) => name === state) ?? ('pending' satisfies Tab);
    return this.requests.inbox(tab, typeof after === 'string' && UUID.test(after) ? after : null);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.approve(actorOf(user), id, body ?? {});
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.decline(actorOf(user), id, body ?? {});
  }

  @Post(':id/revoke')
  @HttpCode(200)
  revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.requests.revoke(actorOf(user), id);
  }
}

@Module({
  imports: [AccessModule],
  controllers: [CopyRequestController, CopyInboxController],
  providers: [
    declareFeature(COPY_FEATURE, 'Yêu cầu bản sao', 'Bạn đọc đã đăng nhập xin bản sao một tài liệu đang chờ mở hoặc chỉ dành cho nhóm khác, thủ thư kho số duyệt từng yêu cầu. Chỉ có ở tài liệu mà giấy phép cho tải về. Bản sao không có dấu mờ theo người nhận.'),
    ...TEMPLATES,
    copyRequestPersonalData,
    { provide: ClientIp, useFactory: () => new ClientIp(loadConfig().trustedProxies) },
    {
      provide: CopyRequests,
      inject: [Database, CopyAccess, Notifier],
      useFactory: (db: Database, copies: CopyAccess, notifier: Notifier) => new CopyRequests(db, copies, notifier),
    },
  ],
})
export class CopyRequestModule {}
