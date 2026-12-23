import type { Database } from '../database/database.js';
import { sql } from '../database/sql.js';

export type AppName = 'web' | 'media' | 'repo';

export interface AddressSettings {
  readonly allowHttp: boolean;
  /** Cổng trên máy phát triển. Máy thật để null, dùng 443. */
  readonly ports: Readonly<Record<AppName, number | null>>;
}

/** Địa chỉ công khai của từng ứng dụng, lấy từ tên miền trường đã khai chứ không từ header của yêu cầu. */
export class Addresses {
  constructor(
    private readonly db: Database,
    private readonly settings: AddressSettings,
  ) {}

  /** Không có dấu / cuối. null: trường chưa có tên miền cho ứng dụng này. */
  async of(app: AppName): Promise<string | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ domain: string }>(sql`
        SELECT domain FROM tenancy.my_domain WHERE app = ${app} ORDER BY is_primary DESC, domain LIMIT 1`),
    );
    const { allowHttp, ports } = this.settings;
    return row ? `${allowHttp ? 'http' : 'https'}://${row.domain}${ports[app] ? `:${ports[app]}` : ''}` : null;
  }
}
