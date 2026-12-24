import { type DynamicModule, Module } from '@nestjs/common';

export interface RoleInfo {
  /** Thứ tự ở màn hình phân quyền. Để cách nhau để chèn thêm được. */
  readonly order: number;
  readonly label: string;
  /** Giới hạn được trong một cơ sở. */
  readonly perLibrary: boolean;
  readonly about: string;
}

/**
 * Các vai trò quản trị trường cấp được ở màn hình phân quyền (docs/18, mục 18.4). Module nào dùng vai trò nào thì khai ở
 * manifest.ts của module đó; không khai thì chỉ cấp được bằng SQL.
 */
export class RoleRegistry {
  private readonly roles = new Map<string, RoleInfo>();

  constructor(declared: Iterable<Readonly<Record<string, RoleInfo>>>) {
    const all = [...declared].flatMap((roles) => Object.entries(roles)).sort(([, a], [, b]) => a.order - b.order);
    for (const [role, info] of all) {
      if (this.roles.has(role)) throw new Error(`Hai module cùng khai vai trò "${role}"`);
      this.roles.set(role, info);
    }
  }

  get(role: unknown): RoleInfo | undefined {
    return typeof role === 'string' ? this.roles.get(role) : undefined;
  }

  list(): { role: string; label: string; perLibrary: boolean; about: string }[] {
    return [...this.roles].map(([role, { label, perLibrary, about }]) => ({ role, label, perLibrary, about }));
  }
}

@Module({})
export class RolesModule {
  static with(declared: Iterable<Readonly<Record<string, RoleInfo>>>): DynamicModule {
    return {
      module: RolesModule, global: true,
      providers: [{ provide: RoleRegistry, useValue: new RoleRegistry(declared) }], exports: [RoleRegistry],
    };
  }
}
