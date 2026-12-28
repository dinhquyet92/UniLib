import { Body, Controller, Delete, Get, Headers, HttpException, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { isIP } from 'node:net';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { audit } from '../catalog/public.js';
import { type Limits, type Mode, Policies, TENANT_BURST_FACTOR, DEFAULT_TENANT_RATE, DEFAULTS, type Rule } from './policy.js';
import { Enforcer } from './enforcer.js';

const KINDS = ['ip', 'campus', 'lms', 'client', 'person'] as const;
const MODES: readonly Mode[] = ['off', 'observe', 'enforce'];
const refuse = (fields: Record<string, string>) => new HttpException({ code: 'invalid', message: 'Có mục chưa đúng', fields }, 422);

/** If-Match mang phiên bản của cả cấu hình (RFC 9110, mục 13.1.1): thiếu thì 428, lệch thì 412. */
function expectedVersion(header: string | undefined): number {
  if (header === undefined) throw new HttpException({ code: 'precondition_required', message: 'Cần header If-Match' }, 428);
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!match) throw new HttpException({ code: 'precondition_failed', message: 'If-Match không đúng dạng' }, 412);
  return Number(match[1]);
}

function cidr(value: unknown): string {
  const [address = '', bits, extra] = String(value ?? '').trim().split('/');
  const version = isIP(address);
  const max = version === 4 ? 32 : 128;
  if (!version || extra !== undefined || (bits !== undefined && !(/^\d{1,3}$/.test(bits) && Number(bits) <= max))) throw refuse({ network: 'Dải IP không đúng, ví dụ 10.20.0.0/24' });
  return bits === undefined ? `${address}/${max}` : `${address}/${bits}`;
}

@Controller('v1/rate-limit')
@Access({ roles: ['api_admin'] })
export class RateLimitAdminController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(Policies) private readonly policies: Policies,
    @Inject(Enforcer) private readonly enforcer: Enforcer,
  ) {}

  private get ceiling(): number {
    return this.context.require().requestsPerSecond ?? DEFAULT_TENANT_RATE;
  }

  @Get()
  async view(@Res({ passthrough: true }) reply: FastifyReply) {
    const tenant = this.context.require();
    this.policies.forget(tenant.id); // màn hình luôn thấy cấu hình mới nhất
    const policy = await this.policies.of(tenant);
    reply.header('etag', `"${policy.version}"`);
    return {
      mode: policy.mode,
      version: policy.version,
      ceiling: { perSecond: this.ceiling, burst: this.ceiling * TENANT_BURST_FACTOR },
      defaults: DEFAULTS,
      rules: policy.rules,
      exceeded24h: await this.enforcer.limiter.exceeded(tenant.id),
      counter: this.enforcer.limiter.healthy ? 'shared' : 'local',
      hasLms: policy.hasLms,
    };
  }

  @Put('mode')
  async setMode(@CurrentUser() user: Principal, @Headers('if-match') ifMatch: string | undefined, @Body() body: { mode?: unknown } | undefined) {
    const expected = expectedVersion(ifMatch);
    const mode = body?.mode as Mode;
    if (!MODES.includes(mode)) throw refuse({ mode: 'Chế độ phải là off, observe hoặc enforce' });
    return this.write(user, expected, 'rate_limit.mode', { mode }, async (tx) => {
      await tx.query(sql`UPDATE platform.rate_limit_setting SET mode = ${mode}`);
    });
  }

  @Post('rules')
  async add(@CurrentUser() user: Principal, @Headers('if-match') ifMatch: string | undefined, @Body() body: Record<string, unknown> | undefined) {
    const expected = expectedVersion(ifMatch);
    const rule = this.parse(body);
    return this.write(user, expected, 'rate_limit.rule_add', rule, async (tx) => {
      await this.checkOverlap(tx, rule, null);
      await tx.query(sql`
        INSERT INTO platform.rate_limit_rule (kind, network, client_id, per_second, burst, note)
        VALUES (${rule.kind}, ${rule.network}::cidr, ${rule.clientId}, ${rule.perSecond}, ${rule.burst}, ${rule.note})`);
    });
  }

  @Put('rules/:id')
  async change(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined, @Body() body: Record<string, unknown> | undefined) {
    const expected = expectedVersion(ifMatch);
    const rule = this.parse(body);
    return this.write(user, expected, 'rate_limit.rule_change', { id, ...rule }, async (tx) => {
      await this.checkOverlap(tx, rule, id);
      const changed = await tx.query(sql`
        UPDATE platform.rate_limit_rule SET kind = ${rule.kind}, network = ${rule.network}::cidr, client_id = ${rule.clientId},
               per_second = ${rule.perSecond}, burst = ${rule.burst}, note = ${rule.note}
         WHERE id = ${id} RETURNING id`);
      if (changed.length === 0) throw new HttpException({ code: 'not_found', message: 'Không có quy tắc này' }, 404);
    });
  }

  @Delete('rules/:id')
  @HttpCode(200)
  async remove(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined) {
    const expected = expectedVersion(ifMatch);
    return this.write(user, expected, 'rate_limit.rule_remove', { id }, async (tx) => {
      const gone = await tx.query(sql`DELETE FROM platform.rate_limit_rule WHERE id = ${id} RETURNING id`);
      if (gone.length === 0) throw new HttpException({ code: 'not_found', message: 'Không có quy tắc này' }, 404);
    });
  }

  private parse(body: Record<string, unknown> | undefined): Omit<Rule, 'id' | 'note'> & { note: string | null } {
    const fields: Record<string, string> = {};
    const kind = body?.kind as Rule['kind'];
    if (!KINDS.includes(kind)) fields.kind = 'Loại phải là ip, campus, lms, client hoặc person';
    const numbers = (name: 'perSecond' | 'burst'): number => {
      const value = body?.[name];
      if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 1_000_000) fields[name] = 'Phải là số nguyên dương';
      return value as number;
    };
    const perSecond = numbers('perSecond');
    const burst = numbers('burst');
    if (!fields.perSecond && perSecond > this.ceiling) fields.perSecond = `Không được cao hơn trần của trường (${this.ceiling}/giây)`;
    if (!fields.perSecond && !fields.burst && burst < perSecond) fields.burst = 'Burst không được thấp hơn tốc độ';
    const note = body?.note === undefined || body.note === null || body.note === '' ? null : String(body.note);
    if (note && note.length > 200) fields.note = 'Tối đa 200 ký tự';
    let network: string | null = null;
    let clientId: string | null = null;
    if (kind === 'campus' || kind === 'lms') {
      try {
        network = cidr(body?.network);
      } catch (error) {
        fields.network = ((error as HttpException).getResponse() as { fields: { network: string } }).fields.network;
      }
    } else if (body?.network) fields.network = 'Loại này không có dải IP';
    if (kind === 'client') {
      clientId = typeof body?.clientId === 'string' && /^[!-~]{1,200}$/.test(body.clientId) ? body.clientId : null;
      if (!clientId) fields.clientId = 'Cần client id của máy';
    } else if (body?.clientId) fields.clientId = 'Chỉ loại client có client id';
    if (Object.keys(fields).length) throw refuse(fields);
    return { kind, network, clientId, perSecond, burst, note };
  }

  /** Hai dải cùng loại chồng nhau thì không biết áp dụng dòng nào. */
  private async checkOverlap(tx: Tx, rule: { kind: string; network: string | null }, except: string | null): Promise<void> {
    if (!rule.network) return;
    const clash = await tx.query(sql`
      SELECT 1 FROM platform.rate_limit_rule
       WHERE kind = ${rule.kind} AND network && ${rule.network}::cidr AND id IS DISTINCT FROM ${except}::uuid LIMIT 1`);
    if (clash.length) throw new HttpException({ code: 'cidr_overlap', message: 'Dải IP chồng lên một dải đã khai cùng loại' }, 409);
  }

  /** So phiên bản ngay trong câu UPDATE, không đọc rồi ghi (mục 3.5). */
  private async write(user: Principal, expected: number, action: string, detail: object, change: (tx: Tx) => Promise<void>) {
    const actor = user.person?.id ?? null;
    const tenant = this.context.require();
    const version = await this.db.transaction(async (tx) => {
      const rows = expected === 0
        ? await tx.query<{ version: number }>(sql`
            INSERT INTO platform.rate_limit_setting (version, updated_by) VALUES (1, ${actor}) ON CONFLICT (tenant_id) DO NOTHING RETURNING version`)
        : await tx.query<{ version: number }>(sql`
            UPDATE platform.rate_limit_setting SET version = version + 1, updated_at = now(), updated_by = ${actor}
             WHERE version = ${expected} RETURNING version`);
      if (rows.length === 0) throw new HttpException({ code: 'precondition_failed', message: 'Người khác vừa sửa, tải lại rồi làm lại' }, 412);
      await change(tx);
      await audit(tx, actor, action, 'rate_limit', detail);
      return rows[0]?.version as number;
    });
    this.policies.forget(tenant.id);
    return { version };
  }
}

export type { Limits };
