import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { MACHINE, type Machine } from '../../auth/machine-token.js';
import { PRINCIPAL, type Principal } from '../../auth/principal.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { setDeniedHandler } from '../../http/problem.js';
import { requestIp } from '../../http/request-context.js';
import { TenantContext } from '../../tenancy/tenant-context.js';

const WINDOW_MS = 10 * 60_000;
const MAX_KEYS = 10_000;

/**
 * Người hoặc máy ĐÃ xác thực bị chặn (403) thì ghi `access.denied`: đường dẫn theo mẫu và lý do, không ghi query hay thân.
 * Một dòng cho mỗi (chủ thể, đường, lý do) trong 10 phút, đếm theo từng instance. 401 ẩn danh không ghi để kẻ dội không làm đầy nhật ký.
 */
@Injectable()
export class Denials implements OnModuleInit {
  private readonly seen = new Map<string, number>();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  onModuleInit(): void {
    setDeniedHandler((request, reason) => void this.record(request, reason).catch(() => undefined));
  }

  async record(request: FastifyRequest, reason: string, now = Date.now()): Promise<void> {
    let tenant;
    try { tenant = this.tenants.require(); } catch { return; }
    const principal = (request as unknown as Record<symbol, unknown>)[PRINCIPAL] as Principal | undefined;
    const machine = (request as unknown as Record<symbol, unknown>)[MACHINE] as Machine | undefined;
    if (!principal && !machine) return;
    const path = request.routeOptions?.url ?? 'unknown';
    const subject = principal ? `person:${principal.person?.id ?? principal.sub}` : `machine:${machine?.clientId}`;
    const key = `${tenant.id}|${subject}|${request.method} ${path}|${reason}`;
    const last = this.seen.get(key);
    if (last !== undefined && now - last < WINDOW_MS) return;
    this.seen.set(key, now);
    if (this.seen.size > MAX_KEYS) for (const [k, at] of this.seen) if (now - at >= WINDOW_MS) this.seen.delete(k);

    const detail = JSON.stringify({ method: request.method, reason, ...(machine && { client: machine.clientId }), ...(principal && !principal.person && { guest: true }) });
    await this.db.transaction((tx) => tx.query(sql`
      INSERT INTO platform.audit_log (actor_kind, actor_id, action, resource, ip, detail)
      VALUES (${principal ? 'person' : 'client'}, ${principal?.person?.id ?? null}, 'access.denied', ${path}, ${requestIp()}, ${detail})`));
  }
}
