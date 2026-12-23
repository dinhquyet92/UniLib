import type { OnModuleDestroy } from '@nestjs/common';
import type { TenantRunner } from '../../tenancy/tenant-runner.js';
import type { Ingestion } from './ingestion.js';

const IDLE_MS = 1_000;
const CLEAN_UP_MS = 60_000;

/** Quét và cất tệp tải lên, lần lượt từng trường mỗi lượt một tệp. Chạy nhiều worker cùng lúc được. */
export class UploadWorker implements OnModuleDestroy {
  private readonly stopping = new AbortController();
  private running: Promise<void> | null = null;

  constructor(
    private readonly runner: TenantRunner,
    private readonly ingestion: Ingestion,
  ) {}

  start(): void {
    this.running ??= this.loop();
  }

  /** Đang quét dở thì trả việc lại hàng đợi, worker sau làm tiếp. */
  async onModuleDestroy(): Promise<void> {
    this.stopping.abort(new Error('Worker đang tắt'));
    await this.running;
  }

  private async loop(): Promise<void> {
    const { signal } = this.stopping;
    let cleanUpAt = 0;
    while (!signal.aborted) {
      let busy = false;
      if (Date.now() >= cleanUpAt) {
        cleanUpAt = Date.now() + CLEAN_UP_MS;
        await this.each('Dọn tệp tải lên', () => this.ingestion.cleanUp());
      }
      await this.each('Xử lý tệp tải lên', async () => {
        if (!signal.aborted && (await this.ingestion.next(signal))) busy = true;
      });
      if (!busy && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const done = () => (clearTimeout(timer), signal.removeEventListener('abort', done), resolve());
          const timer = setTimeout(done, IDLE_MS);
          signal.addEventListener('abort', done);
        });
      }
    }
  }

  private async each(what: string, job: () => Promise<void>): Promise<void> {
    try {
      for (const { tenant, error } of await this.runner.forEach(job)) console.error(`${what} lỗi:`, tenant.slug, (error as Error).message);
    } catch (error) {
      console.error(`${what} lỗi:`, (error as Error).message);
    }
  }
}
