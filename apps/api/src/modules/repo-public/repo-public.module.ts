import { Body, Controller, Get, Header, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { AccessModule, today } from '../access/public.js';
import { AccessStatus } from '../access/public/rights.js';
import { LicenceRights } from './licence-rights.js';

/** Trạng thái truy cập và giấy phép của một tài liệu công khai, cho trang tài liệu (docs/dac-ta/repo-chuan.md, mục 3.5). */
@Controller('v1/instances')
class RightsController {
  constructor(@Inject(AccessStatus) private readonly status: AccessStatus) {}

  /** 404 giống hệt "không tồn tại" cho tài liệu không công khai. */
  @Get(':id/rights')
  @Access('public')
  @Header('cache-control', 'no-store')
  async rights(@Param('id', ParseUUIDPipe) id: string) {
    const found = (await this.status.of([id])).get(id);
    if (!found) throw new NotFoundException();
    const { instanceId: _, ...rest } = found;
    return {
      status: rest.status,
      embargoUntil: rest.embargoUntil,
      /** Ngày hôm nay theo máy chủ (giờ Việt Nam), để trang tính số ngày còn lại mà không cần đồng hồ trình duyệt. */
      today: today(),
      files: rest.files.map(({ objectId: __, mediaType: ___, ...file }) => file),
      // Yêu cầu bản sao chưa có (docs/dac-ta/repo-chuan.md, PR 5).
      requestable: false,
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
  providers: [LicenceRights],
})
export class RepoPublicModule {}
