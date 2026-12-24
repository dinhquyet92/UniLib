import {
  BadRequestException, Body, Controller, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Post, Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Access, MaybeUser, type Principal } from '../../auth/public.js';
import { ClientIp } from '../../http/client-ip.js';
import { ReadSessions } from '../access/public.js';
import { words } from '../discovery/public.js';
import { TextSearch } from './text-search.js';

const TICKET = /^[\w-]{43}$/;
/** Mỗi phiên đọc tìm tối đa chừng này lần trong một phút, để không ai rút được cả cuốn qua đoạn trích. */
const PER_MINUTE = 20;

@Controller('v1/read-sessions')
export class FulltextController {
  private readonly recent = new Map<string, number[]>();

  constructor(
    @Inject(ReadSessions) private readonly sessions: ReadSessions,
    @Inject(TextSearch) private readonly search: TextSearch,
    @Inject(ClientIp) private readonly clientIp: ClientIp,
  ) {}

  /** Tìm trong tài liệu đang đọc. Cần vé đọc còn hạn: ai đọc được mới tìm được, đúng bản đang mở. */
  @Post('search')
  @HttpCode(200)
  @Access('anyone')
  async find(@Body() body: { ticket?: unknown; q?: unknown } | undefined, @MaybeUser() user: Principal | null, @Req() request: FastifyRequest) {
    if (typeof body?.ticket !== 'string' || !TICKET.test(body.ticket)) throw new BadRequestException();
    const q = typeof body.q === 'string' ? body.q.trim() : '';
    if (q.length > 200 || words(q).length === 0) throw new BadRequestException('Câu tìm trống hoặc dài quá 200 ký tự');
    const ip = this.clientIp.of(request.socket.remoteAddress, request.headers['x-forwarded-for']);
    const target = await this.sessions.searchTarget(body.ticket, { principal: user, ip });
    if (!target) throw new NotFoundException();
    if (!this.allow(target.sessionId)) throw new HttpException('Tìm quá nhanh, hãy chờ một chút', HttpStatus.TOO_MANY_REQUESTS);
    return this.search.inFile(target.fileId, q);
  }

  private allow(session: string): boolean {
    const now = Date.now();
    const times = (this.recent.get(session) ?? []).filter((at) => at > now - 60_000);
    if (times.length >= PER_MINUTE) return false;
    times.push(now);
    this.recent.set(session, times);
    if (this.recent.size > 10_000) for (const [key, list] of this.recent) if (!list.some((at) => at > now - 60_000)) this.recent.delete(key);
    return true;
  }
}
