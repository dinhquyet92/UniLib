import type { Pool } from 'pg';
import type { Tenant } from './tenant-context.js';

interface Entry {
  readonly expiresAt: number;
  readonly tenant: Promise<Tenant | null>;
}

/** Tên miền nào thuộc trường nào. Chỉ gọi các hàm hẹp của schema tenancy. */
export class TenantDirectory {
  private readonly cache = new Map<string, Entry>();

  constructor(
    private readonly pool: Pool,
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 1_000,
  ) {}

  /** null: tên miền lạ, chưa xác minh, hoặc trường không hoạt động. */
  resolve(host: string): Promise<Tenant | null> {
    const domain = host.toLowerCase().replace(/\.$/, '');
    if (domain.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return Promise.resolve(null);

    const now = Date.now();
    const cached = this.cache.get(domain);
    if (cached && cached.expiresAt > now) return cached.tenant;

    const tenant = this.lookup(domain);
    this.cache.delete(domain); // ghi lại ở cuối để dòng cũ nhất luôn đứng đầu
    this.cache.set(domain, { expiresAt: now + this.ttlMs, tenant });
    // Header Host do bên ngoài gửi, nên số dòng cache phải có trần.
    if (this.cache.size > this.maxEntries) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    tenant.catch(() => {
      if (this.cache.get(domain)?.tenant === tenant) this.cache.delete(domain);
    });
    return tenant;
  }

  async active(): Promise<Tenant[]> {
    const { rows } = await this.pool.query<Tenant>(
      'SELECT tenant_id AS id, slug FROM tenancy.active_tenants() ORDER BY slug',
    );
    return rows;
  }

  private async lookup(domain: string): Promise<Tenant | null> {
    const { rows } = await this.pool.query<Tenant>(
      'SELECT tenant_id AS id, slug FROM tenancy.resolve($1)',
      [domain],
    );
    return rows[0] ?? null;
  }
}
