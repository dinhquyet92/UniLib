import type { FactoryProvider } from '@nestjs/common';
import type { Database, Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Tính năng bật tắt được theo trường. */
export class FeatureFlag {
  constructor(
    readonly key: string,
    /** Tên và mô tả cho quản trị trường đọc. */
    readonly label: string,
    readonly about: string,
  ) {}
}

/** Thêm vào `providers` của module sở hữu tính năng; không phải khai thêm ở đâu. */
export const declareFeature = (key: string, label: string, about: string): FactoryProvider<FeatureFlag> => ({
  provide: Symbol(`feature:${key}`), useFactory: () => new FeatureFlag(key, label, about),
});

export interface FeatureView {
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly enabled: boolean;
}

/**
 * Cờ tính năng của trường đang phục vụ, mặc định tắt. Dùng để đưa mã chưa xong vào develop mà bạn đọc chưa thấy, và để
 * từng trường tự chọn. Không phải chỗ phân quyền: ai được làm gì vẫn do @Access.
 */
export class Features {
  private readonly flags = new Map<string, FeatureFlag>();

  constructor(private readonly db: Database) {}

  /** Chỉ EventsModule gọi, lúc khởi động. */
  register(flag: FeatureFlag): void {
    if (this.flags.has(flag.key)) throw new Error(`Hai module cùng khai cờ tính năng "${flag.key}"`);
    this.flags.set(flag.key, flag);
  }

  has(key: string): boolean {
    return this.flags.has(key);
  }

  async isOn(key: string): Promise<boolean> {
    if (!this.has(key)) throw new Error(`Chưa khai cờ tính năng "${key}"`); // gõ sai thì báo, không âm thầm coi là tắt
    const [row] = await this.db.transaction((tx) => tx.query<{ enabled: boolean }>(sql`SELECT enabled FROM platform.feature WHERE key = ${key}`));
    return row?.enabled ?? false;
  }

  async list(): Promise<FeatureView[]> {
    const rows = await this.db.transaction((tx) => tx.query<{ key: string }>(sql`SELECT key FROM platform.feature WHERE enabled`));
    const on = new Set(rows.map(({ key }) => key));
    return [...this.flags.values()].map(({ key, label, about }) => ({ key, label, about, enabled: on.has(key) }));
  }

  /** Trả về false nếu cờ vốn đã như vậy. */
  async set(tx: Tx, key: string, enabled: boolean, by: string): Promise<boolean> {
    const rows = await tx.query(sql`
      INSERT INTO platform.feature AS f (key, enabled, updated_by) VALUES (${key}, ${enabled}, ${by})
      ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE f.enabled <> EXCLUDED.enabled RETURNING 1 AS changed`);
    return rows.length > 0;
  }
}
