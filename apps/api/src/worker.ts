import 'reflect-metadata';
import { DiscoveryService, NestFactory } from '@nestjs/core';
import { AppModule } from './app.js';
import { findJobs } from './jobs/background-job.js';
import { JobRunner } from './jobs/job-runner.js';
import { Indexer } from './modules/discovery/public.js';
import { PageIndexer } from './modules/fulltext/public.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

// Chạy mọi việc nền: phương thức nào có @BackgroundJob thì tự được chạy, không khai ở đây.
// `node dist/worker.js --reindex <mã trường>` dựng lại chỉ mục của một trường rồi thoát.
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'], abortOnError: false });
const tenants = app.get(TenantRunner);
const indexer = app.get<Indexer | null>(Indexer);
if (!indexer) throw new Error('Thiếu biến môi trường OPENSEARCH_URL');

const at = process.argv.indexOf('--reindex');
if (at > 0) {
  const slug = process.argv[at + 1];
  const pageIndexer = app.get<PageIndexer | null>(PageIndexer, { strict: false });
  let found = false;
  const failures = await tenants.forEach(async (tenant) => {
    if (tenant.slug !== slug) return;
    found = true;
    console.log(`Đã dựng lại chỉ mục của ${slug}: ${await indexer.rebuild()} tài liệu`);
    if (pageIndexer) console.log(`Đã dựng lại chỉ mục trang của ${slug}: ${await pageIndexer.rebuild()} bản đọc có chữ`);
  });
  for (const { error } of failures) console.error(error);
  if (!found) console.error(`Không có trường đang hoạt động nào mã "${slug}"`);
  await app.close();
  process.exit(found && failures.length === 0 ? 0 : 1);
}

const stopped = new Promise<void>((resolve) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => resolve());
});
const jobs = findJobs(app.get(DiscoveryService, { strict: false }).getProviders().map(({ instance }) => instance));
const runner = new JobRunner(tenants, jobs);
runner.start();
console.log(`UniLib worker: đang chạy ${jobs.length} việc nền: ${jobs.map(({ name }) => name).join('; ')}`);
await stopped;
await runner.stop();
await app.close();
