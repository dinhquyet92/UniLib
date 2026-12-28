import { AsyncLocalStorage } from 'node:async_hooks';

export interface Tenant {
  readonly id: string;
  readonly slug: string;
  /** Trần số yêu cầu mỗi giây của cả trường, do người vận hành đặt. Chỉ có khi tra từ tên miền. */
  readonly requestsPerSecond?: number;
}

interface Scope {
  readonly tenant: Tenant;
  personId: string | null;
}

export class MissingTenantError extends Error {
  constructor() {
    super('Chưa xác định trường cho thao tác này');
    this.name = 'MissingTenantError';
  }
}

/** Trường và người dùng của yêu cầu hoặc tác vụ đang chạy. Không có giá trị mặc định. */
export class TenantContext {
  private readonly storage = new AsyncLocalStorage<Scope>();

  run<T>(tenant: Tenant, fn: () => T): T {
    return this.storage.run({ tenant, personId: null }, fn);
  }

  require(): Tenant {
    return this.scope().tenant;
  }

  /** Người đang đăng nhập, dùng cho RLS của dữ liệu riêng tư. null: khách hoặc tác vụ nền. */
  get personId(): string | null {
    return this.scope().personId;
  }

  /** Chỉ AccessGuard gọi, sau khi đã kiểm token. */
  signIn(personId: string): void {
    this.scope().personId = personId;
  }

  private scope(): Scope {
    const scope = this.storage.getStore();
    if (!scope) throw new MissingTenantError();
    return scope;
  }
}
