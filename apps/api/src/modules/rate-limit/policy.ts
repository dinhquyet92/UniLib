import { Inject, Injectable } from '@nestjs/common';
import { BlockList, isIP } from 'node:net';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { TenantContext, type Tenant } from '../../tenancy/tenant-context.js';

export type Mode = 'off' | 'observe' | 'enforce';
export interface Limits {
  readonly perSecond: number;
  readonly burst: number;
}
export interface Rule extends Limits {
  readonly id: string;
  readonly kind: 'ip' | 'campus' | 'lms' | 'client' | 'person';
  readonly network: string | null;
  readonly clientId: string | null;
  readonly note: string | null;
}

/** Mặc định ở mục 3.4; là số khởi đầu, chưa có số đo thật. */
export const DEFAULTS = {
  ip: { perSecond: 50, burst: 500 },
  lms: { perSecond: 50, burst: 300 },
  client: { perSecond: 20, burst: 100 },
  person: { perSecond: 20, burst: 100 },
} as const satisfies Record<string, Limits>;
export const TENANT_BURST_FACTOR = 2;
export const DEFAULT_TENANT_RATE = 100;

const bucketOf = (rule: Rule | undefined, fallback: Limits): Limits => (rule ? { perSecond: rule.perSecond, burst: rule.burst } : fallback);

/** Cấu hình đã nạp của một trường, kèm các hàm chọn hạn mức. */
export class Policy {
  private readonly lmsNets: { rule: Rule; list: BlockList }[];
  private readonly campusNets: { rule: Rule; list: BlockList }[];
  private readonly clients: Map<string, Rule>;
  private readonly defaults: Partial<Record<'ip' | 'person', Rule>> = {};

  constructor(
    readonly mode: Mode,
    readonly version: number,
    readonly rules: readonly Rule[],
    readonly tenantRate: number,
  ) {
    const nets = (kind: 'lms' | 'campus') => rules.filter((r) => r.kind === kind && r.network).map((rule) => ({ rule, list: net(rule.network as string) }));
    this.lmsNets = nets('lms');
    this.campusNets = nets('campus');
    this.clients = new Map(rules.filter((r) => r.kind === 'client').map((r) => [r.clientId as string, r]));
    for (const rule of rules) if (rule.kind === 'ip' || rule.kind === 'person') this.defaults[rule.kind] = rule;
  }

  /** Giới hạn của cả trường: trần x 2 cho burst. */
  get tenant(): Limits {
    return { perSecond: this.tenantRate, burst: this.tenantRate * TENANT_BURST_FACTOR };
  }
  get hasLms(): boolean {
    return this.lmsNets.length > 0;
  }
  lms(ip: string): Rule | undefined {
    return find(this.lmsNets, ip);
  }
  /** Hạn mức cho một IP: dải campus nếu khớp, không thì mặc định. */
  ip(ip: string): Limits {
    return bucketOf(find(this.campusNets, ip), bucketOf(this.defaults.ip, DEFAULTS.ip));
  }
  client(clientId: string): Limits {
    return bucketOf(this.clients.get(clientId), DEFAULTS.client);
  }
  person(): Limits {
    return bucketOf(this.defaults.person, DEFAULTS.person);
  }
}

function net(cidr: string): BlockList {
  const [address = '', bits] = cidr.split('/');
  const list = new BlockList();
  const v4 = isIP(address) === 4;
  list.addSubnet(address, Number(bits ?? (v4 ? 32 : 128)), v4 ? 'ipv4' : 'ipv6');
  return list;
}

function find(nets: readonly { rule: Rule; list: BlockList }[], ip: string): Rule | undefined {
  const version = isIP(ip);
  if (!version) return undefined;
  return nets.find(({ list }) => list.check(ip, version === 4 ? 'ipv4' : 'ipv6'))?.rule;
}

/** Cấu hình giới hạn của từng trường, nhớ 60 giây: đổi trên màn hình có hiệu lực sau tối đa chừng đó. */
@Injectable()
export class Policies {
  private readonly cache = new Map<string, { until: number; policy: Promise<Policy> }>();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly context: TenantContext,
    private readonly ttlMs = 60_000,
  ) {}

  /** Chạy được ngoài phạm vi yêu cầu: tự đặt trường. */
  of(tenant: Tenant): Promise<Policy> {
    const cached = this.cache.get(tenant.id);
    if (cached && cached.until > Date.now()) return cached.policy;
    const policy = this.context.run(tenant, () => this.load(tenant));
    this.cache.set(tenant.id, { until: Date.now() + this.ttlMs, policy });
    if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
    policy.catch(() => {
      if (this.cache.get(tenant.id)?.policy === policy) this.cache.delete(tenant.id);
    });
    return policy;
  }

  forget(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  private load(tenant: Tenant): Promise<Policy> {
    return this.db.transaction(async (tx) => {
      const [setting] = await tx.query<{ mode: Mode; version: number }>(sql`SELECT mode, version FROM platform.rate_limit_setting`);
      const rules = await tx.query<Rule>(sql`
        SELECT id, kind, host(network) || CASE WHEN masklen(network) = CASE family(network) WHEN 4 THEN 32 ELSE 128 END THEN '' ELSE '/' || masklen(network) END AS network,
               client_id AS "clientId", per_second AS "perSecond", burst, note
          FROM platform.rate_limit_rule ORDER BY kind, created_at, id`);
      return new Policy(setting?.mode ?? 'observe', setting?.version ?? 0, rules, tenant.requestsPerSecond ?? DEFAULT_TENANT_RATE);
    });
  }
}
