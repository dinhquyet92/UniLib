import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { PublicFiles } from './public-files.js';
import { type CacheUnlock, type GrantRequest, ReadSessions } from './read-sessions.js';

const SIGNATURE = /^[A-Za-z0-9+/]{40,200}={0,2}$/;

/** Gateway đã kiểm thử thách; ở đây chỉ kiểm dạng. Chữ ký được kiểm ở ReaderDevices.unlock. */
function parseUnlock(raw: unknown): CacheUnlock {
  const { deviceId, nonce, seq, sig } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof deviceId !== 'string' || !UUID.test(deviceId) || typeof nonce !== 'string' || nonce.length > 200) throw new BadRequestException();
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1 || typeof sig !== 'string' || !SIGNATURE.test(sig)) throw new BadRequestException();
  return { deviceId: deviceId.toLowerCase(), nonce, seq, sig };
}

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
    const { ticket, device, purpose, bytes, page, unlock } = body ?? {};
    if (typeof ticket !== 'string' || typeof device !== 'string' || device.length < 32) throw new BadRequestException();
    if (purpose !== 'open' && purpose !== 'content' && purpose !== 'download' && purpose !== 'page' && purpose !== 'cache_unlock') throw new BadRequestException();
    if (typeof bytes !== 'number' || !(bytes >= 0)) throw new BadRequestException();
    if (purpose === 'page' && (typeof page !== 'number' || !Number.isInteger(page) || page < 1)) throw new BadRequestException();
    return this.sessions.grant({
      ticket, device, purpose, bytes, ...(purpose === 'page' && { page: page as number }),
      ...(purpose === 'cache_unlock' && { unlock: parseUnlock(unlock) }),
    });
  }

  /** Tệp mở, tải thẳng từ tên miền kho mà không cần vé. */
  @Post('public')
  @HttpCode(200)
  @Access('gateway')
  open(@Body() body: { objectId?: unknown; partial?: unknown } | undefined) {
    if (typeof body?.objectId !== 'string' || !UUID.test(body.objectId)) throw new BadRequestException();
    return this.files.grant(body.objectId, body.partial !== true);
  }
}
