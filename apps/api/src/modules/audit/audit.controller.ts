import { createHmac, timingSafeEqual } from 'node:crypto';
import { Body, Controller, Get, HttpCode, HttpException, Inject, Post, Query, Headers, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { isIP } from 'node:net';
import { Access, CurrentUser, type Principal, RecentAuth } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { requestIp } from '../../http/request-context.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { audit } from '../catalog/public.js';

const MAX_EXPORT = 100_000;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const WIDE_DAYS = 31;
const FAILURE_WINDOW_MS = 10 * 60_000;
const FAILURE_REASONS = ['het-han', 'tu-choi', 'loi', 'thieu-buoc-hai'] as const;

const refuse = (fields: Record<string, string>, message = 'Có mục chưa đúng') => new HttpException({ code: 'invalid', message, fields }, 422);

interface Filter {
  readonly from: string | null;
  readonly to: string | null;
  readonly action: string | null;
  readonly actor: string | null;
  readonly resource: string | null;
  readonly ip: string | null;
}

interface Row {
  id: string;
  at: string;
  actorKind: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  resource: string;
  ip: string | null;
  detail: Record<string, unknown>;
}

const text = (value: unknown, field: string, max = 200): string | null => {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > max || /\p{C}/u.test(value)) throw refuse({ [field]: 'Giá trị không đúng' });
  return value;
};

function instant(value: unknown, field: string): string | null {
  const raw = text(value, field, 40);
  if (raw === null) return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) throw refuse({ [field]: 'Thời điểm không đúng, ví dụ 2026-12-01T00:00:00Z' });
  return at.toISOString();
}

/** `ten.hanh.dong*` khớp theo tiền tố; không có dấu * thì khớp đúng. Ký tự đặc biệt của LIKE được thoát. */
const likeOf = (action: string): string => action.replace(/[\\%_]/g, '\\$&').replace(/\\\*$/, '%').replace(/\*$/, '%');

function filterOf(query: Record<string, unknown>): Filter {
  const actor = text(query.actor, 'actor', 36);
  if (actor !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)) throw refuse({ actor: 'Mã người không đúng' });
  const ip = text(query.ip, 'ip', 45);
  if (ip !== null && !isIP(ip)) throw refuse({ ip: 'Địa chỉ IP không đúng' });
  const action = text(query.action, 'action', 100);
  const from = instant(query.from, 'from');
  const to = instant(query.to, 'to');
  if (from && to && from >= to) throw refuse({ to: 'Thời điểm kết thúc phải sau thời điểm bắt đầu' });
  return { from, to, action: action === null ? null : likeOf(action), actor, resource: text(query.resource, 'resource'), ip };
}

const wide = ({ from, to }: Filter): boolean =>
  !from || (new Date(to ?? Date.now()).getTime() - new Date(from).getTime()) / 86_400_000 > WIDE_DAYS;

const csvCell = (value: unknown): string => {
  let cell = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`; // chống công thức bảng tính
  return `"${cell.replaceAll('"', '""')}"`;
};

@Controller('v1')
export class AuditController {
  private readonly failures = new Map<string, number>();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  private sign(filter: Filter, at: string, id: string): string {
    const { rateLimitSalt } = loadConfig();
    const mac = createHmac('sha256', `${rateLimitSalt}:${this.tenants.require().id}`).update(JSON.stringify([filter, at, id])).digest('base64url');
    return `${Buffer.from(JSON.stringify([at, id])).toString('base64url')}.${mac}`;
  }

  private open(cursor: string, filter: Filter): { at: string; id: string } {
    const [body = '', mac = ''] = cursor.split('.');
    try {
      const [at, id] = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as [string, string];
      const expected = Buffer.from(this.sign(filter, at, id).split('.')[1] ?? '');
      if (typeof at === 'string' && typeof id === 'string' && expected.length === Buffer.byteLength(mac) && timingSafeEqual(expected, Buffer.from(mac))) return { at, id };
    } catch {
      // rơi xuống lỗi chung
    }
    throw new HttpException({ code: 'invalid_cursor', message: 'Con trỏ trang không đúng hoặc đã đổi bộ lọc' }, 400);
  }

  private rows(tx: Tx, f: Filter, after: { at: string; id: string } | null, limit: number): Promise<Row[]> {
    return tx.query<Row & Record<string, unknown>>(sql`
      SELECT a.id, to_char(a.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, a.actor_kind AS "actorKind", a.actor_id AS "actorId",
             p.full_name AS "actorName", a.action, a.resource, host(a.ip) AS ip, a.detail
        FROM platform.audit_log a LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (a.tenant_id, a.actor_id)
      WHERE a.at >= coalesce(${f.from}::timestamptz, '-infinity') AND a.at < coalesce(${f.to}::timestamptz, 'infinity')
        AND (${f.action}::text IS NULL OR a.action LIKE ${f.action})
        AND (${f.actor}::uuid IS NULL OR a.actor_id = ${f.actor}::uuid)
        AND (${f.resource}::text IS NULL OR a.resource = ${f.resource})
        AND (${f.ip}::inet IS NULL OR a.ip = ${f.ip}::inet)
        AND (${after?.at ?? null}::timestamptz IS NULL OR (a.at, a.id) < (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
      ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`);
  }

  @Get('audit')
  @Access({ roles: ['auditor'] })
  async list(@CurrentUser() user: Principal, @Query() query: Record<string, unknown>) {
    const filter = filterOf(query);
    const limit = Math.min(Math.max(Number.parseInt(String(query.limit ?? DEFAULT_PAGE), 10) || DEFAULT_PAGE, 1), MAX_PAGE);
    const after = typeof query.cursor === 'string' && query.cursor ? this.open(query.cursor, filter) : null;
    return this.db.transaction(async (tx) => {
      // Xem khoảng rộng cũng là một thao tác đáng ghi; chỉ ghi ở trang đầu để cuộn không làm đầy nhật ký.
      if (!after && wide(filter)) await audit(tx, user.person?.id ?? null, 'audit.view_wide', 'audit', { ...filter });
      const found = await this.rows(tx, filter, after, limit + 1);
      const items = found.slice(0, limit);
      const last = items.at(-1);
      return { items, nextCursor: found.length > limit && last ? this.sign(filter, last.at, last.id) : null, retentionMonths: 24 };
    });
  }

  @Get('audit/export')
  @Access({ roles: ['auditor'] })
  @RecentAuth()
  async export(@CurrentUser() user: Principal, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: FastifyReply) {
    const filter = filterOf(query);
    if (!filter.from || !filter.to) throw refuse({ from: 'Cần chọn khoảng thời gian để xuất' });
    const found = await this.db.transaction(async (tx) => {
      const rows = await this.rows(tx, filter, null, MAX_EXPORT + 1);
      if (rows.length > MAX_EXPORT) return null;
      await audit(tx, user.person?.id ?? null, 'audit.export', 'audit', { ...filter, rows: rows.length });
      return rows;
    });
    if (found === null) throw new HttpException({ code: 'too_many_rows', message: `Quá ${MAX_EXPORT} dòng, hãy thu hẹp khoảng thời gian hoặc bộ lọc` }, 422);
    const head = ['at', 'actorKind', 'actorId', 'actorName', 'action', 'resource', 'ip', 'detail'];
    const lines = [head.map(csvCell).join(','), ...found.map((row) => [row.at, row.actorKind, row.actorId, row.actorName, row.action, row.resource, row.ip, row.detail].map(csvCell).join(','))];
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="nhat-ky.csv"').header('cache-control', 'no-store');
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  /**
   * Cổng web và quản trị báo đăng nhập hỏng (xảy ra ở Next, API không thấy). Bằng khoá riêng; không ghi tên đăng nhập.
   * Gộp một dòng cho mỗi (IP, ứng dụng, lý do) trong 10 phút. Báo hỏng không được làm hỏng trang đăng nhập nên luôn trả 200.
   */
  @Post('auth/failures')
  @HttpCode(200)
  @Access('public')
  async failed(@Headers('authorization') given: string | undefined, @Body() body: { app?: unknown; reason?: unknown } | undefined) {
    const key = loadConfig().authFailureKey;
    const expected = Buffer.from(`Bearer ${key ?? ''}`);
    const actual = Buffer.from(given ?? '');
    if (!key || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new HttpException({ code: 'forbidden', message: 'Forbidden' }, 403);
    if ((body?.app !== 'web' && body?.app !== 'admin') || !FAILURE_REASONS.includes(body?.reason as never)) throw refuse({ reason: 'Lý do không đúng' });
    const ip = requestIp();
    const id = `${this.tenants.require().id}|${ip ?? '?'}|${body.app}|${body.reason as string}`;
    const now = Date.now();
    const last = this.failures.get(id);
    if (last === undefined || now - last >= FAILURE_WINDOW_MS) {
      this.failures.set(id, now);
      if (this.failures.size > 10_000) for (const [k, at] of this.failures) if (now - at >= FAILURE_WINDOW_MS) this.failures.delete(k);
      await this.db.transaction((tx) => audit(tx, null, 'auth.login_failed', body.app as string, { reason: body.reason }));
    }
    return { ok: true };
  }
}
