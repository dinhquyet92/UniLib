import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access as Rule, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { declareFeature, Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { Access, PROXY_FEATURE } from './access.js';
import { Licences } from './licence.js';
import { Renewals } from './renewals.js';
import { Titles } from './titles.js';

type Raw = Record<string, unknown>;

/** Hợp đồng CSDL, KBART và cấu hình truy cập ngoài, cho thủ thư phụ trách cơ sở dữ liệu mua. */
@Controller('v1/erm')
@Rule({ roles: ['eresource_manager'] })
class ErmController {
  constructor(
    @Inject(Licences) private readonly licences: Licences,
    @Inject(Titles) private readonly titles: Titles,
    @Inject(Access) private readonly access: Access,
  ) {}

  @Get('licences')
  overview() {
    return this.licences.list();
  }

  @Post('licences')
  createLicence(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.licences.saveLicence(null, body ?? {}, user);
  }

  @Put('licences/:id')
  updateLicence(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.licences.saveLicence(id, body ?? {}, user);
  }

  @Delete('licences/:id')
  removeLicence(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.licences.removeLicence(id, user);
  }

  @Post('agreements')
  createAgreement(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.licences.saveAgreement(null, body ?? {}, user);
  }

  @Put('agreements/:id')
  updateAgreement(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.licences.saveAgreement(id, body ?? {}, user);
  }

  @Delete('agreements/:id')
  removeAgreement(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.licences.removeAgreement(id, user);
  }

  @Get('kbart')
  kbart() {
    return this.titles.overview();
  }

  @Post('kbart/:resourceId')
  @HttpCode(200)
  importKbart(@Param('resourceId', ParseUUIDPipe) resourceId: string, @Query('name') name: unknown, @Body() body: unknown, @CurrentUser() user: Principal) {
    if (!Buffer.isBuffer(body) || !body.length) throw new BadRequestException({ code: 'invalid', message: 'Hãy chọn tệp KBART' });
    return this.titles.import(resourceId, body, typeof name === 'string' ? name : null, user);
  }

  @Get('titles')
  find(@Query('q') q: unknown) {
    return this.titles.find(q);
  }

  @Get('access')
  accessOverview() {
    return this.access.overview();
  }

  @Put('access/config')
  saveConfig(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.access.saveConfig(body ?? {}, user);
  }

  @Put('access/:resourceId')
  saveAccess(@Param('resourceId', ParseUUIDPipe) resourceId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.access.saveAccess(resourceId, body ?? {}, user);
  }
}

/** Bạn đọc mở một cơ sở dữ liệu: chỉ chuyển tới URL lưu trong CSDL, không nhận đích từ yêu cầu. */
@Controller('v1/eresources')
@Rule('member')
class OpenController {
  constructor(@Inject(Access) private readonly access: Access) {}

  @Get(':id/open')
  async open(@Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const location = await this.access.open(id);
    await reply.status(302).header('location', location).header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send();
  }
}

/** ERM: hợp đồng CSDL, KBART, truy cập ngoài (docs/dac-ta/ill-nhan-authority.md, mục 3.4). Cờ `acquisitions` do module acquisition khai. */
@Module({
  controllers: [ErmController, OpenController],
  providers: [
    declareFeature(PROXY_FEATURE, 'Mở cơ sở dữ liệu qua proxy', 'Bạn đọc đã đăng nhập mở cơ sở dữ liệu từ ngoài khuôn viên qua proxy của trường (EZproxy). Cần khai tiền tố proxy và tên miền của từng cơ sở dữ liệu ở mục Hợp đồng CSDL.'),
    declareWebhookEvent('vn.edu.unilib.eresource.licence_expiring.v1', 'Hợp đồng CSDL sắp hết hạn'),
    declareWebhookEvent('vn.edu.unilib.eresource.cancel_by.v1', 'Thoả thuận CSDL sắp tới hạn báo huỷ'),
    { provide: Licences, inject: [Database, Features], useFactory: (db: Database, features: Features) => new Licences(db, features) },
    { provide: Titles, inject: [Database, Licences], useFactory: (db: Database, licences: Licences) => new Titles(db, licences) },
    { provide: Access, inject: [Database, Features, Licences], useFactory: (db: Database, features: Features, licences: Licences) => new Access(db, features, licences) },
    { provide: Renewals, inject: [Database, Features], useFactory: (db: Database, features: Features) => new Renewals(db, features) },
  ],
})
export class ErmModule {}
