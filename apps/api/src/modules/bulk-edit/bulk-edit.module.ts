import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { CatalogModule } from '../catalog/public.js';
import { declareFeature } from '../events/public/features.js';
import { BulkEdits, FEATURE } from './bulk-edits.js';

type Raw = Record<string, unknown>;

/** Sửa metadata hàng loạt: chọn, xem trước, áp theo lô, hoàn tác. Chỉ biên mục viên toàn trường (kiểm trong BulkEdits). */
@Controller('v1/preservation/bulk-edits')
@Access({ roles: ['cataloger'] })
class BulkEditController {
  constructor(@Inject(BulkEdits) private readonly edits: BulkEdits) {}

  @Get()
  list(@CurrentUser() user: Principal) {
    return this.edits.list(user);
  }

  /** Danh mục thao tác, bộ sưu tập và giới hạn, để màn hình dựng biểu mẫu. */
  @Get('options')
  options(@CurrentUser() user: Principal) {
    return this.edits.options(user);
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.edits.create(user, body ?? {});
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.edits.get(user, id);
  }

  @Post(':id/preview')
  @HttpCode(200)
  preview(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    const page = Number(body?.page ?? 1);
    return this.edits.preview(user, id, Number.isInteger(page) && page >= 1 && page <= 20 ? page : 1);
  }

  @Post(':id/apply')
  @HttpCode(200)
  apply(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.edits.apply(user, id, body ?? {});
  }

  @Post(':id/undo')
  @HttpCode(200)
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.edits.undo(user, id);
  }
}

@Module({
  imports: [CatalogModule],
  controllers: [BulkEditController],
  providers: [
    declareFeature(FEATURE, 'Sửa metadata hàng loạt', 'Biên mục viên toàn trường chọn nhiều biểu ghi, xem trước rồi sửa cùng lúc các trường an toàn (đề mục, bộ sưu tập, ngôn ngữ, nhà xuất bản, năm, loại) và hoàn tác trong 30 ngày. Biểu ghi bị sửa sẽ có ngày cập nhật mới, nên hệ thống LMS kéo lại qua OAI-PMH.'),
    BulkEdits,
  ],
})
export class BulkEditModule {}
