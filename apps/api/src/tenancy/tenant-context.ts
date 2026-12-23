import { AsyncLocalStorage } from 'node:async_hooks';

export interface Tenant {
  readonly id: string;
  readonly slug: string;
}

export class MissingTenantError extends Error {
  constructor() {
    super('Chưa xác định trường cho thao tác này');
    this.name = 'MissingTenantError';
  }
}

/** Trường của yêu cầu hoặc tác vụ đang chạy. Không có giá trị mặc định. */
export class TenantContext {
  private readonly storage = new AsyncLocalStorage<Tenant>();

  run<T>(tenant: Tenant, fn: () => T): T {
    return this.storage.run(tenant, fn);
  }

  require(): Tenant {
    const tenant = this.storage.getStore();
    if (!tenant) throw new MissingTenantError();
    return tenant;
  }
}
