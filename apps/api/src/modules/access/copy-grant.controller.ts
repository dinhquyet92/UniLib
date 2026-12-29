import { BadRequestException, Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { CopyAccess } from './public/copy.js';

const SECRET = /^[\w-]{43}$/;

/** Chỉ media-gateway gọi: đổi vé tải bản sao lấy khoá nội bộ của tệp. Khoá không bao giờ tới trình duyệt. */
@Controller('v1/media')
export class CopyGrantController {
  constructor(@Inject(CopyAccess) private readonly copies: CopyAccess) {}

  @Post('copy-grant')
  @HttpCode(200)
  @Access('gateway')
  grant(@Body() body: { ticket?: unknown; device?: unknown } | undefined) {
    const { ticket, device } = body ?? {};
    if (typeof ticket !== 'string' || !SECRET.test(ticket) || typeof device !== 'string' || !SECRET.test(device)) throw new BadRequestException();
    return this.copies.redeem(ticket, device);
  }
}
