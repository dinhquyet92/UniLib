import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { PublicFiles } from './public-files.js';
import { type GrantRequest, ReadSessions } from './read-sessions.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Chỉ media-gateway gọi. Trường vẫn suy ra từ tên miền mà trình duyệt đã mở. */
@Controller('v1/media')
export class MediaController {
  constructor(
    @Inject(ReadSessions) private readonly sessions: ReadSessions,
    @Inject(PublicFiles) private readonly files: PublicFiles,
  ) {}

  @Get('origins')
  @Access('gateway')
  async origins() {
    return { origins: await this.sessions.origins() };
  }

  @Post('grant')
  @HttpCode(200)
  @Access('gateway')
  grant(@Body() body: Partial<Record<keyof GrantRequest, unknown>> | undefined) {
    const { ticket, device, purpose, bytes, page } = body ?? {};
    if (typeof ticket !== 'string' || typeof device !== 'string' || device.length < 32) throw new BadRequestException();
    if (purpose !== 'open' && purpose !== 'content' && purpose !== 'download' && purpose !== 'page') throw new BadRequestException();
    if (typeof bytes !== 'number' || !(bytes >= 0)) throw new BadRequestException();
    if (purpose === 'page' && (typeof page !== 'number' || !Number.isInteger(page) || page < 1)) throw new BadRequestException();
    return this.sessions.grant({ ticket, device, purpose, bytes, ...(purpose === 'page' && { page: page as number }) });
  }

  /** Tệp mở, tải thẳng từ tên miền kho mà không cần vé. */
  @Post('public')
  @HttpCode(200)
  @Access('gateway')
  open(@Body() body: { objectId?: unknown } | undefined) {
    if (typeof body?.objectId !== 'string' || !UUID.test(body.objectId)) throw new BadRequestException();
    return this.files.grant(body.objectId);
  }
}
