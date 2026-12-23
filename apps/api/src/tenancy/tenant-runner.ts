import type { Tenant, TenantContext } from './tenant-context.js';
import type { TenantDirectory } from './tenant-directory.js';

/** Đặt trường cho tác vụ nền, nơi không có yêu cầu HTTP để suy ra từ tên miền. */
export class TenantRunner {
  constructor(
    private readonly directory: TenantDirectory,
    private readonly context: TenantContext,
  ) {}

  /** Chạy một việc trong hàng đợi. Trường đã dừng thì từ chối, không chạy nhầm. */
  async runFor<T>(tenantId: string, job: () => Promise<T>): Promise<T> {
    const tenant = (await this.directory.active()).find((t) => t.id === tenantId);
    if (!tenant) throw new Error(`Trường ${tenantId} không hoạt động`);
    return this.context.run(tenant, job);
  }

  /** Lần lượt từng trường. Một trường lỗi không chặn các trường sau. */
  async forEach(job: (tenant: Tenant) => Promise<void>): Promise<{ tenant: Tenant; error: unknown }[]> {
    const failures: { tenant: Tenant; error: unknown }[] = [];
    for (const tenant of await this.directory.active()) {
      try {
        await this.context.run(tenant, () => job(tenant));
      } catch (error) {
        failures.push({ tenant, error });
      }
    }
    return failures;
  }
}
