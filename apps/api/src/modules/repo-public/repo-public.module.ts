import { Body, Controller, Get, Header, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Access, CurrentUser, MaybeUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { ClientIp } from '../../http/client-ip.js';
import { AccessModule, today } from '../access/public.js';
import { CopyAccess } from '../access/public/copy.js';
import { AccessStatus } from '../access/public/rights.js';
import { LicenceRights } from './licence-rights.js';

/** Trạng thái truy cập và giấy phép của một tài liệu công khai, cho trang tài liệu (docs/dac-ta/repo-chuan.md, mục 3.5). */
@Controller('v1/instances')
class RightsController {
  constructor(
    @Inject(AccessStatus) private readonly status: AccessStatus,
    @Inject(CopyAccess) private readonly copies: CopyAccess,
    @Inject(ClientIp) private readonly clientIp: ClientIp,
  ) {}

  /**
   * 404 giống hệt "không tồn tại" cho tài liệu không công khai. Trạng thái và giấy phép luôn như khách thấy; chỉ requestable
   * tính theo người đang xem, nếu có đăng nhập.
   */
  @Get(':id/rights')
  @Access('anyone')
  @Header('cache-control', 'no-store')
  async rights(@Param('id', ParseUUIDPipe) id: string, @MaybeUser() principal: Principal | null, @Req() request: FastifyRequest) {
    const found = (await this.status.of([id])).get(id);
    if (!found) throw new NotFoundException();
    const { instanceId: _, ...rest } = found;
    const ip = this.clientIp.of(request.socket.remoteAddress, request.headers['x-forwarded-for']);
    const asks = (await this.copies.files({ instanceId: id }, { principal, ip })).map(({ ask }) => ask);
    return {
      status: rest.status,
      embargoUntil: rest.embargoUntil,
      /** Ngày hôm nay theo máy chủ (giờ Việt Nam), để trang tính số ngày còn lại mà không cần đồng hồ trình duyệt. */
      today: today(),
<<<<<<< HEAD
      files: rest.files.map(({ objectId: __, mediaType: ___, ...file }) => file),
      // Yêu cầu bản sao chưa có (docs/dac-ta/repo-chuan.md, PR 5).
      requestable: false,
=======
      files: rest.files.map(({ objectId: __, ...file }) => file),
      /** Có tệp mà chính người đang xem xin được bản sao (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md). Khách: luôn false. */
      requestable: asks.includes('request'),
      /** Khách chưa đăng nhập: đăng nhập rồi có thể xin bản sao. */
      requestableAfterSignIn: asks.includes('sign_in'),
>>>>>>> a-pr5
    };
  }
}

/** Form quyền của thủ thư: địa chỉ giấy phép và câu bản quyền. Cùng đường dẫn với bản đọc online của màn hình biên mục. */
@Controller('v1/cataloging')
@Access({ roles: ['cataloger'] })
class LicenceRightsController {
  constructor(@Inject(LicenceRights) private readonly rights: LicenceRights) {}

  @Get('digital-objects/:id/licence-rights')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.rights.get(id);
  }

  @Put('digital-objects/:id/licence-rights')
  save(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.rights.save(id, body ?? {}, user);
  }
}

@Module({
  imports: [AccessModule],
  controllers: [RightsController, LicenceRightsController],
  providers: [LicenceRights, { provide: ClientIp, useFactory: () => new ClientIp(loadConfig().trustedProxies) }],
})
export class RepoPublicModule {}
