import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { type GrantRequest, ReadSessions } from './read-sessions.js';

/** Chỉ media-gateway gọi. Trường vẫn suy ra từ tên miền mà trình duyệt đã mở. */
@Controller('v1/media')
export class MediaController {
  constructor(@Inject(ReadSessions) private readonly sessions: ReadSessions) {}

  @Get('origins')
  @Access('gateway')
  async origins() {
    return { origins: await this.sessions.origins() };
  }

  @Post('grant')
  @HttpCode(200)
  @Access('gateway')
  grant(@Body() body: Partial<Record<keyof GrantRequest, unknown>> | undefined) {
    const { ticket, device, purpose, bytes } = body ?? {};
    if (typeof ticket !== 'string' || typeof device !== 'string' || device.length < 32) throw new BadRequestException();
    if (purpose !== 'open' && purpose !== 'content' && purpose !== 'download') throw new BadRequestException();
    if (typeof bytes !== 'number' || !(bytes >= 0)) throw new BadRequestException();
    return this.sessions.grant({ ticket, device, purpose, bytes });
  }
}
