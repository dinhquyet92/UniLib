import { setTimeout as sleep } from 'node:timers/promises';
import type { TenantRunner } from '../tenancy/tenant-runner.js';
import type { Job } from './background-job.js';

const RETRY_MS = 10 * 60_000; // việc thưa mà lỗi thì không đợi hết chu kỳ

/** Cổng ops (packages/ops) gắn vào đây khi có; không có thì không làm gì. Dùng Symbol.for nên không phụ thuộc gói đó. */
interface OpsHook { jobStarted(name: string, everyMs: number): void; jobDone(name: string, ok: boolean): void }
const ops = (): OpsHook | undefined => (globalThis as Record<symbol, unknown>)[Symbol.for('unilib.ops')] as OpsHook | undefined;

/** Chạy các việc nền, mỗi việc một vòng. Lỗi ở một trường không chặn trường khác, lỗi ở một việc không chặn việc khác. */
export class JobRunner {
  private readonly stopping = new AbortController();
  private running: Promise<unknown> | null = null;

  constructor(
    private readonly tenants: TenantRunner,
    private readonly jobs: readonly Job[],
  ) {}

  start(): void {
    this.running ??= Promise.all(this.jobs.map((job) => this.loop(job)));
  }

  /** Chờ việc đang dở dừng hẳn. */
  async stop(): Promise<void> {
    this.stopping.abort(new Error('Worker đang tắt'));
    await this.running;
  }

  private async loop(job: Job): Promise<void> {
    const { signal } = this.stopping;
    ops()?.jobStarted(job.name, job.everyMs);
    while (!signal.aborted) {
      const { more, failed } = await this.once(job, signal);
      if (more) continue;
      await sleep(failed ? Math.min(job.everyMs, RETRY_MS) : job.everyMs, undefined, { signal }).catch(() => {});
    }
  }

  private async once(job: Job, signal: AbortSignal): Promise<{ more: boolean; failed: boolean }> {
    let more = false;
    let failed = false;
    const run = async () => {
      if (signal.aborted) return;
      if (Number(await job.run(signal)) > 0) more = job.drain === true;
    };
    const report = (error: unknown, where = '') => {
      failed = true;
      console.error(`Việc nền "${job.name}" lỗi${where}:`, (error as Error).message);
    };
    try {
      if (job.scope === 'global') await run();
      else for (const { tenant, error } of await this.tenants.forEach(run)) report(error, ` ở ${tenant.slug}`);
    } catch (error) {
      report(error);
    }
    ops()?.jobDone(job.name, !failed);
    return { more, failed };
  }
}
