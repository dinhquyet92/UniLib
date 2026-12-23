import { Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { invalid } from '../catalog/public.js';
import { OnlineDocuments } from './online-documents.js';
import { Uploads } from './uploads.js';

type Raw = Record<string, unknown>;

/** Bản đọc online trong màn hình biên mục. Vai trò xét ở đây, phạm vi toàn trường xét trong OnlineDocuments. */
@Controller('v1/cataloging')
@Access({ roles: ['cataloger'] })
export class RepositoryController {
  constructor(
    @Inject(OnlineDocuments) private readonly documents: OnlineDocuments,
    @Inject(Uploads) private readonly uploads: Uploads,
  ) {}

  @Get('records/:id/online')
  section(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.documents.section(id, user);
  }

  /** Mở lượt tải một tài liệu số mới, kèm quyền đọc sẽ áp dụng khi tệp vào kho. */
  @Post('records/:id/uploads')
  begin(@Param('id', ParseUUIDPipe) instanceId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.documents.upload({ instanceId }, inputOf(body), user);
  }

  /** Mở lượt tải phiên bản mới. Quyền đọc giữ nguyên. */
  @Post('digital-objects/:id/uploads')
  beginVersion(@Param('id', ParseUUIDPipe) objectId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.documents.upload({ objectId }, inputOf(body), user);
  }

  @Put('digital-objects/:id/policy')
  change(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.documents.change(id, body ?? {}, user);
  }

  @Post('digital-objects/:id/close')
  @HttpCode(200)
  close(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.documents.close(id, user);
  }

  @Put('uploads/:id/parts/:n')
  receive(@Param('id', ParseUUIDPipe) id: string, @Param('n', ParseIntPipe) n: number, @Body() data: unknown, @CurrentUser() user: Principal) {
    const by = this.documents.editor(user);
    if (!Buffer.isBuffer(data) || n < 1) throw invalid({ file: 'Phần tệp trống hoặc gửi sai kiểu' });
    return this.uploads.receive(id, n, data, by);
  }

  @Post('uploads/:id/finish')
  @HttpCode(200)
  finish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.uploads.finish(id, this.documents.editor(user));
  }

  @Post('uploads/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.uploads.cancel(id, this.documents.editor(user));
  }

  @Post('uploads/:id/retry')
  @HttpCode(200)
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.uploads.retry(id, this.documents.editor(user));
  }
}

const inputOf = (body: Raw | undefined) => ({ fileName: body?.fileName, size: body?.size, label: body?.label, policy: body?.policy });
