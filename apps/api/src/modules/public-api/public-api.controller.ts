import { BadRequestException, Controller, Get, Headers, Inject, Param, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { type Machine, CurrentMachine } from '../../auth/machine-token.js';
import { Access } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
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
        SELECT id, kind, title, subtitle, language, publisher, published_year AS "publishedYear",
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
        SELECT l.id, i.barcode, n.title, l.checked_out_at AS "checkedOutAt", l.due_at AS "dueAt", l.renewals, l.due_at < now() AS overdue, to_char(l.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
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
        SELECT h.id, n.title, h.state, h.placed_at AS "placedAt", h.pickup_until AS "pickupUntil", lib.code AS "pickupLibrary", to_char(h.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
          FROM circulation.hold h
          JOIN iam.person p ON (p.tenant_id, p.id) = (h.tenant_id, h.person_id)
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (h.tenant_id, h.instance_id)
          JOIN iam.library lib ON (lib.tenant_id, lib.id) = (h.tenant_id, h.pickup_library)
         WHERE p.external_id = ${code} AND h.state IN ('waiting', 'ready')
           AND (${after?.[0] ?? null}::timestamptz IS NULL OR (h.placed_at, h.id) > (${after?.[0] ?? null}::timestamptz, ${after?.[1] ?? null}::uuid))
         ORDER BY h.placed_at, h.id LIMIT ${limit + 1}`));
    return this.cached(reply, inm, this.page(filter, q.cursor, limit, rows, (row) => [row.cursorAt, row.id]));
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
