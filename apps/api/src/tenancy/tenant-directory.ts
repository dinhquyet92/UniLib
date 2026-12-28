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

  /** Chỉ chạy được với tài khoản thuộc unilib_worker. */
  async active(): Promise<Tenant[]> {
    const { rows } = await this.pool.query<Tenant>(
      'SELECT tenant_id AS id, slug FROM tenancy.active_tenants() ORDER BY slug',
    ).catch(needsWorker);
    return rows;
  }

  /** Trường đang rời đi, đã đóng đủ lâu để không còn dòng nào ghi thêm. Chỉ cho lệnh xuất dữ liệu. */
  async closing(slug: string): Promise<Tenant | null> {
    const { rows } = await this.pool.query<Tenant>(
      'SELECT tenant_id AS id, slug FROM tenancy.closing_tenant($1)',
      [slug],
    ).catch(needsWorker);
    return rows[0] ?? null;
  }

  private async lookup(domain: string): Promise<Tenant | null> {
    const { rows } = await this.pool.query<Tenant & { rps: number }>(
      'SELECT tenant_id AS id, slug, requests_per_s AS rps FROM tenancy.resolve($1)',
      [domain],
    );
    const row = rows[0];
    return row ? { id: row.id, slug: row.slug, requestsPerSecond: row.rps } : null;
  }
}

/** API nối bằng unilib_app nên không liệt kê được các trường; worker và lệnh vận hành cần tài khoản riêng. */
export function needsWorker(error: unknown): never {
  if ((error as { code?: string }).code === '42501') {
    throw new Error('Tài khoản CSDL thiếu quyền chạy việc nền. Worker và lệnh vận hành phải dùng tài khoản thuộc unilib_worker.', { cause: error });
  }
  throw error;
}
