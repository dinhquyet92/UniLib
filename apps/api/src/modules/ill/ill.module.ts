import { Body, Controller, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { actorOf } from '../catalog/public.js';
import { declareFeature } from '../events/public/features.js';
import { ILL_LIBRARIAN, type Raw } from './input.js';
import { IllNotices } from './notices.js';
import { illPersonalData } from './personal-data.js';
import { Partners } from './partners.js';
import { FEATURE, IllRequests } from './requests.js';
import { TEMPLATES } from './templates.js';

/** Thủ thư liên thư viện. */
@Controller('v1/ill')
@Access({ roles: [ILL_LIBRARIAN] })
class IllController {
  constructor(
    @Inject(IllRequests) private readonly requests: IllRequests,
    @Inject(Partners) private readonly partners: Partners,
  ) {}

  @Get('requests')
  @Header('cache-control', 'no-store')
  list(@Query() query: Raw, @CurrentUser() user: Principal) {
    return this.requests.list(user, query);
  }

  @Post('requests')
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.create(user, body ?? {});
  }

  @Get('requests/:id')
  @Header('cache-control', 'no-store')
  detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.requests.detail(user, id);
  }

  @Get('requests/:id/slip')
  @Header('cache-control', 'no-store')
  slip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.requests.slip(user, id);
  }

  @Post('requests/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.approve(user, id, body ?? {});
  }

  @Post('requests/:id/ship')
  @HttpCode(200)
  ship(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.ship(user, id, body ?? {});
  }

  @Post('requests/:id/receive')
  @HttpCode(200)
  receive(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.receive(user, id, body ?? {});
  }

  @Post('requests/:id/return')
  @HttpCode(200)
  giveBack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.requests.giveBack(user, id);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.cancel(user, id, body ?? {});
  }

  @Put('requests/:id/fee')
  fee(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.setFee(user, id, body ?? {});
  }

  @Get('partners')
  async listPartners() {
    return { partners: await this.partners.list() };
  }

  @Post('partners')
  createPartner(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.partners.create(actorOf(user), body ?? {});
  }

  @Put('partners/:id')
  updatePartner(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.partners.update(actorOf(user), id, body ?? {});
  }
}

/** Bạn đọc: chỉ yêu cầu của chính mình, mã người lấy từ phiên đăng nhập. */
@Controller('v1/me/ill/requests')
@Access('member')
class MyIllController {
  constructor(@Inject(IllRequests) private readonly requests: IllRequests) {}

  @Get()
  @Header('cache-control', 'no-store')
  mine(@CurrentUser() user: Principal) {
    return this.requests.mine(actorOf(user));
  }

  @Post()
  ask(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.requests.ask(actorOf(user), body ?? {});
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.requests.cancelMine(actorOf(user), id);
  }
}

@Module({
  controllers: [IllController, MyIllController],
  providers: [
    IllRequests, Partners, IllNotices, ...TEMPLATES, illPersonalData,
    declareFeature(FEATURE, 'Liên thư viện', 'Bạn đọc nhờ thư viện mượn sách hoặc xin bản sao ở thư viện ngoài; thủ thư theo dõi cả sách mượn về lẫn sách cho thư viện ngoài mượn.'),
  ],
})
export class IllModule {}
