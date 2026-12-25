import { afterEach, expect, it, vi } from 'vitest';
import { BackgroundJob, findJobs, type JobOptions } from '../src/jobs/background-job.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import type { Tenant } from '../src/tenancy/tenant-context.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';

const school = { current: '' };
const tenants = new TenantRunner(
  { active: async () => [{ id: '1', slug: 'mot' }, { id: '2', slug: 'hai' }] } as never,
  { run: (tenant: Tenant, job: () => unknown) => ((school.current = tenant.slug), job()) } as never,
);
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => void errors.mockClear());

function job(options: Partial<JobOptions>, run: (signal: AbortSignal) => Promise<unknown>) {
  class Provider {
    @BackgroundJob({ name: 'thử', everyMs: 60_000, scope: 'tenant', ...options })
    work(signal: AbortSignal) {
      return run(signal);
    }
  }
  return new Provider();
}

it('Chạy lần lượt từng trường; trường lỗi không chặn trường sau và được ghi lại kèm tên việc', async () => {
  const seen: string[] = [];
  const runner = new JobRunner(tenants, findJobs([job({}, async () => {
    seen.push(school.current);
    if (school.current === 'mot') throw new Error('hỏng');
  })]));
  runner.start();
  await vi.waitFor(() => expect(errors).toHaveBeenCalledOnce());
  await runner.stop();
  expect(seen).toEqual(['mot', 'hai']);
  expect(errors.mock.calls[0]).toEqual(['Việc nền "thử" lỗi ở mot:', 'hỏng']);
});

it('drain: còn việc thì chạy tiếp ngay, hết mới nghỉ; không có drain thì luôn nghỉ', async () => {
  let left = 3;
  let plain = 0;
  const runner = new JobRunner(tenants, findJobs([
    job({ name: 'lô', scope: 'global', drain: true }, async () => (left > 0 ? left-- : 0)),
    job({ name: 'thường', scope: 'global' }, async () => ++plain),
  ]));
  runner.start();
  await vi.waitFor(() => expect(left).toBe(0));
  await runner.stop();
  expect(plain).toBe(1);
});

it('Việc chậm không bắt việc khác chờ; tắt thì báo cho việc đang dở và chờ nó dừng', async () => {
  let quick = 0;
  let ended = false;
  const runner = new JobRunner(tenants, findJobs([
    job({ name: 'chậm', scope: 'global' }, (signal) => new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => setTimeout(() => ((ended = true), resolve()), 20));
    })),
    job({ name: 'nhanh', scope: 'global', everyMs: 1 }, async () => void quick++),
  ]));
  runner.start();
  await vi.waitFor(() => expect(quick).toBeGreaterThan(3));
  await runner.stop();
  expect(ended).toBe(true);
  const after = quick;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(quick).toBe(after);
});

it('Trùng tên thì báo ngay; một đối tượng xuất hiện hai lần chỉ tính một', () => {
  const one = job({}, async () => {});
  expect(findJobs([one, one, null, 'x'])).toHaveLength(1);
  expect(() => findJobs([one, job({}, async () => {})])).toThrow('Hai việc nền cùng tên "thử"');
});
