import pg, { type Pool } from 'pg';

export type TenantStatus = 'provisioning' | 'active' | 'suspended' | 'closing';
export type DomainApp = 'web' | 'admin' | 'media' | 'repo';

export interface TenantRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: TenantStatus;
  readonly handlePrefix: string | null;
  readonly closingAt: Date | null;
  readonly exportedAt: Date | null;
}

export interface DomainRow {
  readonly domain: string;
  readonly app: DomainApp;
  readonly verified: boolean;
}

export class DirectoryError extends Error {}

const SELECT = `SELECT id, slug, name, status, handle_prefix AS "handlePrefix", closing_at AS "closingAt", exported_at AS "exportedAt" FROM tenancy.tenant`;

/**
 * Danh bạ các trường cho lệnh vận hành. Chỉ chạy được bằng tài khoản thuộc unilib_platform: chỉ `tenancy.tenant` và
 * `tenancy.domain`, không đọc được dữ liệu nghiệp vụ nào (docs/09, mục 9.5).
 */
export class PlatformDirectory {
  constructor(private readonly pool: Pool) {}

  async find(slug: string): Promise<TenantRow | null> {
    const { rows } = await this.pool.query<TenantRow>(`${SELECT} WHERE slug = $1`, [slug]);
    return rows[0] ?? null;
  }

  async list(): Promise<(TenantRow & { domains: DomainRow[] })[]> {
    const { rows } = await this.pool.query<TenantRow>(`${SELECT} ORDER BY slug`);
    return Promise.all(rows.map(async (row) => ({ ...row, domains: await this.domains(row.id) })));
  }

  async domains(tenantId: string): Promise<DomainRow[]> {
    const { rows } = await this.pool.query<{ domain: string; app: DomainApp; verified: boolean }>(
      `SELECT domain, app, verified_at IS NOT NULL AS verified FROM tenancy.domain WHERE tenant_id = $1 ORDER BY app, domain`,
      [tenantId],
    );
    return rows;
  }

  /** Tạo trường ở trạng thái 'provisioning'; đã có thì trả dòng cũ, nhưng từ chối nếu tên khác (tránh ghi đè nhầm). */
  async ensure(slug: string, name: string, handlePrefix: string | null): Promise<{ tenant: TenantRow; created: boolean }> {
    const inserted = await this.pool.query(
      `INSERT INTO tenancy.tenant (slug, name, status, handle_prefix) VALUES ($1, $2, 'provisioning', $3) ON CONFLICT (slug) DO NOTHING`,
      [slug, name, handlePrefix],
    ).catch((error: { code?: string; constraint?: string }) => {
      if (error.code === '23505') throw new DirectoryError(`Tiền tố handle ${handlePrefix} đã thuộc trường khác`);
      throw error;
    });
    const tenant = (await this.find(slug))!;
    if (inserted.rowCount === 0) {
      if (tenant.name !== name) throw new DirectoryError(`Trường "${slug}" đã có với tên "${tenant.name}", khác tên "${name}" vừa đưa. Không ghi đè`);
      if ((tenant.handlePrefix ?? null) !== handlePrefix) throw new DirectoryError(`Trường "${slug}" đã có với tiền tố handle khác. Không ghi đè`);
    }
    return { tenant, created: inserted.rowCount === 1 };
  }

  /** Thêm tên miền; tên đã thuộc trường khác thì báo rõ trường nào giữ (danh bạ được phép cho biết). */
  async addDomains(tenantId: string, domains: readonly { domain: string; app: DomainApp; primary: boolean }[], verified: boolean): Promise<void> {
    for (const { domain, app, primary } of domains) {
      const { rows } = await this.pool.query<{ tenant_id: string; app: string }>(`SELECT tenant_id, app FROM tenancy.domain WHERE domain = $1`, [domain]);
      const owner = rows[0];
      if (owner) {
        if (owner.tenant_id !== tenantId) {
          const holder = await this.pool.query<{ slug: string }>(`SELECT slug FROM tenancy.tenant WHERE id = $1`, [owner.tenant_id]);
          throw new DirectoryError(`Tên miền ${domain} đã thuộc trường "${holder.rows[0]?.slug}"`);
        }
        continue;
      }
      await this.pool.query(
        `INSERT INTO tenancy.domain (domain, tenant_id, app, is_primary, verified_at) VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)`,
        [domain, tenantId, app, primary, verified],
      );
    }
  }

  /** Đổi trạng thái chỉ khi đang ở một trong các trạng thái `from`. Trả false nếu không đổi. */
  async transition(slug: string, from: readonly TenantStatus[], to: Exclude<TenantStatus, 'closing'>): Promise<boolean> {
    const { rowCount } = await this.pool.query(`UPDATE tenancy.tenant SET status = $3 WHERE slug = $1 AND status = ANY($2)`, [slug, from, to]);
    return rowCount === 1;
  }

  /** Bắt đầu rời đi: ghi closing_at (CHECK ràng buộc hai cột này đi cùng nhau). */
  async close(slug: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE tenancy.tenant SET status = 'closing', closing_at = now() WHERE slug = $1 AND status IN ('active','suspended')`,
      [slug],
    );
    return rowCount === 1;
  }
}

/** Kết nối riêng của lệnh vận hành bằng tài khoản unilib_platform. Đóng bằng `close()`. */
export function openPlatformDirectory(url: string): { directory: PlatformDirectory; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: url, max: 2, application_name: 'unilib-admin' });
  return { directory: new PlatformDirectory(pool), close: () => pool.end() };
}
