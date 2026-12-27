import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Access, MaybeUser, type Principal } from '../../auth/public.js';
import { ClientIp } from '../../http/client-ip.js';
import { Analytics } from '../analytics/public/record.js';
import { ReadSessions } from './read-sessions.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_EVENTS = 500;
export const TICKET = /^[\w-]{43}$/;

/** Từ chối là câu trả lời bình thường (200, allow: false) vì phải kèm lý do cho bạn đọc. */
@Controller('v1')
export class ReadingController {
  constructor(
    @Inject(ReadSessions) private readonly sessions: ReadSessions,
    @Inject(ClientIp) private readonly clientIp: ClientIp,
    @Inject(Analytics) private readonly analytics: Analytics,
  ) {}

  @Get('instances/:id/readings')
  @Access('anyone')
  list(@Param('id', ParseUUIDPipe) id: string, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    return this.sessions.list(id, this.reader(user, request));
  }

  @Get('digital-objects/:id')
  @Access('anyone')
  async object(@Param('id', ParseUUIDPipe) id: string, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    const object = await this.sessions.object(id, this.reader(user, request));
    if (!object) throw new NotFoundException();
    return object;
  }

  @Post('read-sessions')
  @HttpCode(200)
  @Access('anyone')
  async open(@Body() body: { objectId?: unknown } | undefined, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    if (typeof body?.objectId !== 'string' || !UUID.test(body.objectId)) throw new BadRequestException();
    const result = await this.sessions.open(body.objectId, this.reader(user, request));
    if (!result) throw new NotFoundException();
    return result;
  }

  @Post('read-sessions/renew')
  @HttpCode(200)
  @Access('anyone')
  async renew(@Body() body: { ticket?: unknown } | undefined, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    const result = await this.sessions.renew(ticketOf(body), this.reader(user, request));
    if (!result) throw new NotFoundException();
    return result;
  }

  /** Chữ của một trang cho trợ năng, chỉ tài liệu được bảo vệ. Tính một trang vào hạn mức đọc. */
  @Post('read-sessions/text')
  @HttpCode(200)
  @Access('anyone')
  async text(
    @Body() body: { ticket?: unknown; page?: unknown } | undefined, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest,
  ) {
    const page = body?.page;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 5000) throw new BadRequestException();
    const result = await this.sessions.pageText(ticketOf(body), page, this.reader(user, request));
    if (result === null) throw new NotFoundException();
    if (result === 'too_fast') throw new HttpException({ reason: 'too_fast', retryAfter: 600 }, HttpStatus.TOO_MANY_REQUESTS);
    if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
    return { text: result.text };
  }

  /**
   * Số trang đã đọc từ đệm trên máy bạn đọc, gửi theo lô lúc có mạng (docs/dac-ta/doc-offline.md). Chỉ là số đếm ẩn
   * danh theo ngày, không dùng để tính hạn mức: bạn đọc tự khai nên giả mạo được.
   */
  @Post('read-sessions/cache-events')
  @HttpCode(200)
  @Access('anyone')
  async cacheEvents(@Body() body: { ticket?: unknown; events?: unknown } | undefined, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    const events = body?.events;
    if (!Array.isArray(events) || events.length > MAX_EVENTS) throw new BadRequestException();
    const target = await this.sessions.searchTarget(ticketOf(body), this.reader(user, request));
    if (!target) throw new NotFoundException();
    const pages = events.filter((event: unknown) => typeof event === 'object' && event !== null && Number.isInteger((event as { page?: unknown }).page)).length;
    if (pages > 0) await this.analytics.record({ name: 'reading.cached_page' }, pages);
    return { accepted: pages };
  }

  @Post('read-sessions/close')
  @HttpCode(200)
  @Access('anyone')
  async close(@Body() body: { ticket?: unknown } | undefined) {
    await this.sessions.close(ticketOf(body));
    return { closed: true };
  }

  private reader(principal: Principal | null, request: FastifyRequest) {
    return { principal, ip: this.clientIp.of(request.socket.remoteAddress, request.headers['x-forwarded-for']) };
  }
}

function ticketOf(body: { ticket?: unknown } | undefined): string {
  if (typeof body?.ticket !== 'string' || !TICKET.test(body.ticket)) throw new BadRequestException();
  return body.ticket;
}
