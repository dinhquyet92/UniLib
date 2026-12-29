import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { type Machine, CurrentMachine } from '../../auth/machine-token.js';
import { Access } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { HoldPort, holdTag } from '../circulation/public/holds.js';
import { PublicApi } from '../openapi/public.js';
import { Cursors, DEFAULT_LIMIT, etagOf, filterHash, limitOf, matches } from './paging.js';

const PAGE = { type: 'object', required: ['items', 'next'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: true } }, next: { type: ['string', 'null'], description: 'Cursor cho trang sau; null khi hết' } } } as const;
const CODE = { code: { description: 'Mã sinh viên hoặc cán bộ trên thẻ' } };
const LIMIT_CURSOR = {
  limit: { description: `Số dòng, 1 đến 100, mặc định ${DEFAULT_LIMIT}`, schema: { type: 'integer', minimum: 1, maximum: 100, default: DEFAULT_LIMIT } },
  cursor: { description: 'Lấy từ trường `next` của trang trước' },
} as const;

/** Chỉ đọc, chỉ cho máy có đúng scope. Dữ liệu người chỉ hỏi được từng mã; mã lạ và mã không có dữ liệu trả giống nhau. */
@Controller('v1')
export class PublicApiController {
  private readonly cursors = new Cursors(loadConfig().rateLimitSalt);

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly tenants: TenantContext,
    @Inject(HoldPort) private readonly holdPort: HoldPort,
  ) {}

  private page<R extends Record<string, unknown>>(filter: unknown, cursor: unknown, limit: number, rows: R[], keyOf: (row: R) => unknown) {
    const tenantId = this.tenants.require().id;
    const more = rows.length > limit;
    const kept = more ? rows.slice(0, limit) : rows;
    // cursorAt giữ đủ micro giây của PostgreSQL; làm tròn tới mili giây thì dòng cuối bị lấy lại ở trang sau.
    const items = kept.map(({ cursorAt: _, ...row }) => row) as unknown as R[];
    return { items, next: more ? this.cursors.encode(tenantId, filterHash(filter), keyOf(kept[kept.length - 1] as R)) : null };
  }

  @Get('instances/changes')
  @Access({ machine: 'instances:read' })
  @PublicApi({
    summary: 'Biểu ghi công khai theo thứ tự thay đổi', tag: 'Đồng bộ', auth: 'bearer', scopes: ['instances:read'],
    description: 'Dùng để đồng bộ: nhớ `next` rồi hỏi lại để nhận phần thay đổi sau đó. Biểu ghi đã từng công bố rồi gỡ vẫn có mặt với `deleted: true`.',
    query: { since: { description: 'Chỉ lấy thay đổi từ thời điểm này (ISO 8601)', schema: { type: 'string', format: 'date-time' } }, ...LIMIT_CURSOR },
    response: { description: 'Một trang thay đổi', schema: PAGE },
    errors: [400, 401, 403],
  })
  async changes(@CurrentMachine() _machine: Machine, @Query() q: Record<string, string>) {
    const limit = limitOf(q.limit);
    const since = q.since ? new Date(q.since) : null;
    if (since && Number.isNaN(since.getTime())) throw new BadRequestException({ code: 'invalid', message: 'since không đúng dạng ISO 8601' });
    const filter = { since: since?.toISOString() ?? null };
    const after = this.cursors.decode<[string, string]>(this.tenants.require().id, filterHash(filter), q.cursor);
    const rows = await this.db.transaction((tx) =>
      tx.query<Record<string, unknown> & { cursorAt: string }>(sql`
        SELECT id, kind, repository.shown_title(tenant_id, id, title) AS title,
               CASE WHEN NOT repository.is_hidden(tenant_id, id) THEN subtitle END AS subtitle, language, publisher, published_year AS "publishedYear",
               visibility <> 'public' AS deleted, updated_at AS "updatedAt", to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
          FROM catalog.instance
         WHERE first_public_at IS NOT NULL
           AND (${since}::timestamptz IS NULL OR updated_at >= ${since}::timestamptz)
           AND (${after?.[0] ?? null}::timestamptz IS NULL OR (updated_at, id) > (${after?.[0] ?? null}::timestamptz, ${after?.[1] ?? null}::uuid))
         ORDER BY updated_at, id LIMIT ${limit + 1}`));
    return this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]);
  }

  @Get('patrons/:code/loans')
  @Access({ machine: 'loans:read' })
  @PublicApi({
    summary: 'Sách bạn đọc đang mượn', tag: 'Bạn đọc', auth: 'bearer', scopes: ['loans:read'],
    description: 'Chỉ sách đang mượn và hạn trả, không có lịch sử đã trả. Mã lạ và mã chưa mượn gì trả giống nhau.',
    params: CODE, query: LIMIT_CURSOR, response: { description: 'Một trang', schema: PAGE }, errors: [400, 401, 403],
  })
  async loans(@CurrentMachine() _machine: Machine, @Param('code') code: string, @Query() q: Record<string, string>, @Headers('if-none-match') inm: string | undefined, @Res({ passthrough: true }) reply: FastifyReply) {
    const limit = limitOf(q.limit);
    const filter = { code };
    const after = this.cursors.decode<[string, string]>(this.tenants.require().id, filterHash(filter), q.cursor);
    const rows = await this.db.transaction((tx) =>
      tx.query<Record<string, unknown> & { cursorAt: string }>(sql`
        SELECT l.id, i.barcode, repository.shown_title(n.tenant_id, n.id, n.title) AS title, l.checked_out_at AS "checkedOutAt", l.due_at AS "dueAt", l.renewals, l.due_at < now() AS overdue, to_char(l.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
          FROM circulation.loan l
          JOIN iam.person p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
          JOIN catalog.item i ON (i.tenant_id, i.id) = (l.tenant_id, l.item_id)
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (i.tenant_id, i.instance_id)
         WHERE p.external_id = ${code} AND l.returned_at IS NULL
           AND (${after?.[0] ?? null}::timestamptz IS NULL OR (l.due_at, l.id) > (${after?.[0] ?? null}::timestamptz, ${after?.[1] ?? null}::uuid))
         ORDER BY l.due_at, l.id LIMIT ${limit + 1}`));
    return this.cached(reply, inm, this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]));
  }

  @Get('patrons/:code/holds')
  @Access({ machine: 'holds:read' })
  @PublicApi({
    summary: 'Đặt trước còn hiệu lực của bạn đọc', tag: 'Bạn đọc', auth: 'bearer', scopes: ['holds:read'],
    params: CODE, query: LIMIT_CURSOR, response: { description: 'Một trang', schema: PAGE }, errors: [400, 401, 403],
  })
  async holds(@CurrentMachine() _machine: Machine, @Param('code') code: string, @Query() q: Record<string, string>, @Headers('if-none-match') inm: string | undefined, @Res({ passthrough: true }) reply: FastifyReply) {
    const limit = limitOf(q.limit);
    const filter = { code };
    const after = this.cursors.decode<[string, string]>(this.tenants.require().id, filterHash(filter), q.cursor);
    const rows = await this.db.transaction((tx) =>
      tx.query<Record<string, unknown> & { cursorAt: string }>(sql`
        SELECT h.id, repository.shown_title(n.tenant_id, n.id, n.title) AS title, h.state, h.placed_at AS "placedAt", h.pickup_until AS "pickupUntil", lib.code AS "pickupLibrary", h.instance_id AS "instanceId", to_char(h.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
          FROM circulation.hold h
          JOIN iam.person p ON (p.tenant_id, p.id) = (h.tenant_id, h.person_id)
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (h.tenant_id, h.instance_id)
          JOIN iam.library lib ON (lib.tenant_id, lib.id) = (h.tenant_id, h.pickup_library)
         WHERE p.external_id = ${code} AND h.state IN ('waiting', 'ready')
           AND (${after?.[0] ?? null}::timestamptz IS NULL OR (h.placed_at, h.id) > (${after?.[0] ?? null}::timestamptz, ${after?.[1] ?? null}::uuid))
         ORDER BY h.placed_at, h.id LIMIT ${limit + 1}`));
    const page = this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]);
    page.items = page.items.map((row) => ({ ...row, etag: holdTag(row as unknown as { id: string; state: string; pickupUntil: string | null }) }));
    return this.cached(reply, inm, page);
  }

  @Post('patrons/:code/holds')
  @HttpCode(201)
  @Access({ machine: 'holds:write' })
  @PublicApi({
    summary: 'Đặt trước thay bạn đọc', tag: 'Bạn đọc', auth: 'bearer', scopes: ['holds:write'], success: 201,
    description: 'Cùng luật với quầy: bạn đọc phải đang hoạt động, không bị chặn thẻ, chưa mượn hay đặt ấn bản này và chưa quá hạn mức. Chỉ ấn bản công khai. Gửi lại khi đã đặt thì nhận 409 `already_held`. Trả `etag` để dùng làm `If-Match` khi huỷ.',
    params: CODE,
    body: { type: 'object', required: ['instanceId', 'library'], additionalProperties: false, properties: { instanceId: { type: 'string', format: 'uuid' }, library: { type: 'string', description: 'Mã cơ sở nhận sách' } } },
    response: { description: 'Đặt trước vừa tạo', schema: { type: 'object', additionalProperties: true } },
    errors: [400, 401, 403, 404, 409, 422],
  })
  async placeHold(@CurrentMachine() machine: Machine, @Param('code') code: string, @Body() body: Record<string, unknown> | undefined, @Res({ passthrough: true }) reply: FastifyReply) {
    const instanceId = typeof body?.instanceId === 'string' && /^[0-9a-f-]{36}$/i.test(body.instanceId) ? body.instanceId : null;
    if (!instanceId) throw new BadRequestException({ code: 'invalid', message: 'instanceId phải là mã biểu ghi (UUID)' });
    const hold = await this.holdPort.place({ patronCode: code, instanceId, libraryCode: String(body?.library ?? '') }, machine.clientId);
    reply.header('etag', hold.etag);
    return hold;
  }

  @Delete('holds/:id')
  @Access({ machine: 'holds:write' })
  @PublicApi({
    summary: 'Huỷ đặt trước thay bạn đọc', tag: 'Bạn đọc', auth: 'bearer', scopes: ['holds:write'],
    description: 'Cần header `If-Match` bằng `etag` của đặt trước: thiếu thì 428, đã đổi thì 412. Đặt trước phải của bạn đọc có mã ở `patron`; không khớp trả 404.',
    params: { id: { schema: { type: 'string', format: 'uuid' } } },
    query: { patron: { required: true, description: 'Mã trên thẻ của bạn đọc' } },
    response: { description: 'Đã huỷ', schema: { type: 'object', required: ['cancelled'], properties: { cancelled: { type: 'boolean' } } } },
    errors: [400, 401, 403, 404, 409, 412, 428],
  })
  async cancelHold(@CurrentMachine() machine: Machine, @Param('id', ParseUUIDPipe) id: string, @Query('patron') patron: string | undefined, @Headers('if-match') ifMatch: string | undefined) {
    if (!patron) throw new BadRequestException({ code: 'invalid', message: 'Cần ?patron=<mã trên thẻ>' });
    return this.holdPort.cancel({ holdId: id, patronCode: patron, ifMatch }, machine.clientId);
  }

  @Get('reading-lists')
  @Access({ machine: 'reading-lists:read' })
  @PublicApi({
    summary: 'Học phần có danh mục học liệu đã công bố', tag: 'Học liệu', auth: 'bearer', scopes: ['reading-lists:read'],
    description: 'Mỗi dòng là một học phần có ít nhất một tài liệu đã công bố. Tài liệu chưa công bố hay chưa xác nhận không được tính.',
    query: { updatedSince: { description: 'Chỉ học phần có thay đổi từ thời điểm này (ISO 8601)', schema: { type: 'string', format: 'date-time' } }, ...LIMIT_CURSOR },
    response: { description: 'Một trang', schema: PAGE }, errors: [400, 401, 403],
  })
  async readingLists(@CurrentMachine() _machine: Machine, @Query() q: Record<string, string>) {
    const limit = limitOf(q.limit);
    const since = q.updatedSince ? new Date(q.updatedSince) : null;
    if (since && Number.isNaN(since.getTime())) throw new BadRequestException({ code: 'invalid', message: 'updatedSince không đúng dạng ISO 8601' });
    const filter = { since: since?.toISOString() ?? null };
    const after = this.cursors.decode<[string, string]>(this.tenants.require().id, filterHash(filter), q.cursor);
    const rows = await this.db.transaction((tx) =>
      tx.query<Record<string, unknown> & { cursorAt: string }>(sql`
        SELECT c.id, c.code, c.title, count(r.id)::int AS items, max(r.updated_at) AS "updatedAt", c.code AS "cursorAt"
          FROM course.course c
          JOIN course.reading_item r ON (r.tenant_id, r.course_id) = (c.tenant_id, c.id)
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (r.tenant_id, r.instance_id) AND n.visibility = 'public'
         WHERE (${after?.[0] ?? null}::text IS NULL OR (c.code, c.id) > (${after?.[0] ?? null}::text, ${after?.[1] ?? null}::uuid))
         GROUP BY c.id, c.code, c.title
        HAVING (${since}::timestamptz IS NULL OR max(r.updated_at) >= ${since}::timestamptz)
         ORDER BY c.code, c.id LIMIT ${limit + 1}`));
    return this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]);
  }

  @Get('reading-lists/:id')
  @Access({ machine: 'reading-lists:read' })
  @PublicApi({
    summary: 'Danh mục học liệu đã công bố của một học phần', tag: 'Học liệu', auth: 'bearer', scopes: ['reading-lists:read'],
    description: '`id` là mã học phần lấy từ danh sách. `section` rỗng nghĩa là áp dụng cho mọi lớp. Có `ETag`.',
    params: { id: { schema: { type: 'string', format: 'uuid' } } },
    response: { description: 'Học phần và các tài liệu', schema: { type: 'object', additionalProperties: true } }, errors: [400, 401, 403, 404],
  })
  async readingList(@CurrentMachine() _machine: Machine, @Param('id', ParseUUIDPipe) id: string, @Headers('if-none-match') inm: string | undefined, @Res({ passthrough: true }) reply: FastifyReply) {
    const { course, items } = await this.db.transaction(async (tx) => {
      const [found] = await tx.query<{ id: string; code: string; title: unknown }>(sql`SELECT id, code, title FROM course.course WHERE id = ${id}`);
      const rows = found ? await tx.query<Record<string, unknown>>(sql`
        SELECT r.id, r.requirement, r.locator, r.week, s.external_id AS section, n.id AS "instanceId", n.title, n.published_year AS "publishedYear"
          FROM course.reading_item r
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (r.tenant_id, r.instance_id) AND n.visibility = 'public'
          LEFT JOIN course.section s ON (s.tenant_id, s.id) = (r.tenant_id, r.section_id)
         WHERE r.course_id = ${id}
         ORDER BY r.position, r.week NULLS LAST, r.id`) : [];
      return { course: found, items: rows };
    });
    // Không có học phần, hay chưa có tài liệu nào công bố: trả giống nhau để không lộ học phần còn nháp.
    if (!course || items.length === 0) throw new NotFoundException({ code: 'not_found', message: 'Không có danh mục này' });
    return this.cached(reply, inm, { id: course.id, code: course.code, title: course.title, items });
  }

  @Get('bookings')
  @Access({ machine: 'bookings:read' })
  @PublicApi({
    summary: 'Phòng và khung giờ đã đặt', tag: 'Không gian', auth: 'bearer', scopes: ['bookings:read'],
    description: 'Tối đa 31 ngày mỗi lần hỏi. Không có tên hay mã người đặt.',
    query: { from: { required: true, description: 'Ngày bắt đầu (ISO 8601)', schema: { type: 'string', format: 'date-time' } }, to: { required: true, description: 'Ngày kết thúc', schema: { type: 'string', format: 'date-time' } }, ...LIMIT_CURSOR },
    response: { description: 'Một trang', schema: PAGE }, errors: [400, 401, 403],
  })
  async bookings(@CurrentMachine() _machine: Machine, @Query() q: Record<string, string>) {
    const limit = limitOf(q.limit);
    const [from, to] = [new Date(q.from ?? ''), new Date(q.to ?? '')];
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new BadRequestException({ code: 'invalid', message: 'from và to phải là thời điểm ISO 8601, to sau from' });
    if (to.getTime() - from.getTime() > 31 * 86_400_000) throw new BadRequestException({ code: 'range_too_long', message: 'Mỗi lần hỏi tối đa 31 ngày' });
    const filter = { from: from.toISOString(), to: to.toISOString() };
    const after = this.cursors.decode<[string, string]>(this.tenants.require().id, filterHash(filter), q.cursor);
    const rows = await this.db.transaction((tx) =>
      tx.query<Record<string, unknown> & { cursorAt: string }>(sql`
        SELECT b.id, r.name AS room, lib.code AS library, lower(b.slot) AS start, upper(b.slot) AS "end", b.state, to_char(lower(b.slot) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
          FROM space.booking b
          JOIN space.room r ON (r.tenant_id, r.id) = (b.tenant_id, b.room_id)
          JOIN iam.library lib ON (lib.tenant_id, lib.id) = (r.tenant_id, r.library_id)
         WHERE b.slot && tstzrange(${from}::timestamptz, ${to}::timestamptz) AND b.state IN ('booked', 'checked_in')
           AND (${after?.[0] ?? null}::timestamptz IS NULL OR (lower(b.slot), b.id) > (${after?.[0] ?? null}::timestamptz, ${after?.[1] ?? null}::uuid))
         ORDER BY lower(b.slot), b.id LIMIT ${limit + 1}`));
    return this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]);
  }

  /** 304 khi `If-None-Match` khớp; không thì đặt ETag. */
  private cached<T>(reply: FastifyReply, ifNoneMatch: string | undefined, body: T): T | undefined {
    const etag = etagOf(body);
    reply.header('etag', etag).header('cache-control', 'private, no-cache');
    if (matches(ifNoneMatch, etag)) {
      reply.status(304);
      return undefined;
    }
    return body;
  }
}
