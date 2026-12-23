import type { Database } from '../database/database.js';
import { sql } from '../database/sql.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/** Dòng 'oidc' trong tenancy.integration. Không có bí mật nào ở đây. */
export interface OidcSettings {
  readonly issuer: string;
  readonly webClientId: string;
  readonly adminClientId: string | null;
  /** Claim trong ID token chứa mã sinh viên/cán bộ, trùng iam.person.external_id. */
  readonly codeClaim: string;
  readonly scope: string;
  /** Giá trị amr được coi là bước xác thực thứ hai; ứng dụng quản trị bắt buộc có. */
  readonly secondFactors: readonly string[];
}

export class OidcSettingsReader {
  private readonly cache = new Map<string, { expiresAt: number; value: Promise<OidcSettings | null> }>();

  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly allowHttp: boolean,
    private readonly ttlMs = 60_000,
  ) {}

  /** null: trường chưa cấu hình đăng nhập. */
  current(): Promise<OidcSettings | null> {
    const { id } = this.tenants.require();
    const cached = this.cache.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const value = this.read();
    this.cache.set(id, { expiresAt: Date.now() + this.ttlMs, value });
    value.catch(() => this.cache.delete(id));
    return value;
  }

  private async read(): Promise<OidcSettings | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ config: Record<string, unknown> }>(
        sql`SELECT config FROM tenancy.my_integration WHERE kind = 'oidc'`,
      ),
    );
    if (!row) return null;
    const { config } = row;
    const text = (key: string): string => {
      const value = config[key];
      if (typeof value !== 'string' || value === '') throw new Error(`Cấu hình OIDC thiếu "${key}"`);
      return value;
    };
    const issuer = text('issuer');
    if (new URL(issuer).protocol !== 'https:' && !this.allowHttp) throw new Error('issuer phải dùng https');
    return {
      issuer,
      webClientId: text('web_client_id'),
      adminClientId: config.admin_client_id === undefined ? null : text('admin_client_id'),
      codeClaim: text('code_claim'),
      scope: config.scope === undefined ? 'openid profile email' : text('scope'),
      secondFactors: Array.isArray(config.second_factors) ? config.second_factors.map(String) : [],
    };
  }
}
