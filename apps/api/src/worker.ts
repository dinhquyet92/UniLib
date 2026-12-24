import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.js';
import { ReadSessions } from './modules/access/public.js';
import { AccountIssues } from './modules/accounts/public.js';
import { Handles } from './modules/catalog/public.js';
import { Desk } from './modules/circulation/public.js';
import { Indexer } from './modules/discovery/public.js';
import { PageIndexer } from './modules/fulltext/public.js';
import { UploadWorker } from './modules/repository/public.js';
import { AuditPartitions } from './tenancy/audit-partitions.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

// Việc nền: cập nhật chỉ mục tìm kiếm và chỉ mục trang, đóng phiên đọc hết hạn, chuyển đặt trước quá hạn lấy, ẩn danh lượt mượn cũ, cấp bù handle, tạo trước và gỡ phân vùng nhật ký, quét tệp tải lên. `node dist/worker.js --reindex <mã trường>` dựng lại
// chỉ mục của một trường rồi thoát.
const IDLE_MS = 2_000;
const CLEAN_UP_MS = 10 * 60_000;
const AUDIT_MS = 6 * 3_600_000;

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'], abortOnError: false });
const runner = app.get(TenantRunner);
const indexer = app.get<Indexer | null>(Indexer);
if (!indexer) throw new Error('Thiếu biến môi trường OPENSEARCH_URL');
const pageIndexer = app.get<PageIndexer | null>(PageIndexer, { strict: false });

const at = process.argv.indexOf('--reindex');
if (at > 0) {
  const slug = process.argv[at + 1];
  let found = false;
  const failures = await runner.forEach(async (tenant) => {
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

let stopping = false;
let wake = () => {};
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    stopping = true;
    wake();
  });
}
console.log('UniLib worker: đang chạy');
app.get(UploadWorker, { strict: false }).start(); // vòng riêng: quét tệp lớn không bắt chỉ mục chờ; app.close() dừng nó
const sessions = app.get(ReadSessions, { strict: false });
const handles = app.get(Handles, { strict: false });
const desk = app.get(Desk, { strict: false });
const accountIssues = app.get(AccountIssues, { strict: false });
const audit = app.get(AuditPartitions);
let cleanUpAt = 0;
let auditAt = 0;
while (!stopping) {
  if (Date.now() >= auditAt) {
    const warning = await audit.ensure();
    if (warning) console.error(warning);
    const dropped = await audit.dropExpired();
    if (typeof dropped === 'string') console.error(dropped);
    else if (dropped > 0) console.log(`Đã gỡ ${dropped} phân vùng nhật ký quá 24 tháng`);
    auditAt = Date.now() + (warning || typeof dropped === 'string' ? CLEAN_UP_MS : AUDIT_MS); // chưa xong thì thử lại sớm và nhắc lại
  }
  if (Date.now() >= cleanUpAt) {
    cleanUpAt = Date.now() + CLEAN_UP_MS;
    const failures = await runner.forEach(async () => {
      await sessions.cleanUp();
      await desk.expireHolds(); // đặt trước quá hạn lấy chuyển cho người kế tiếp (docs/14, mục 14.3)
      while (!stopping && (await desk.anonymize()) > 0); // lượt mượn đã trả quá 90 ngày (docs/03, mục 3.4)
      await accountIssues.cleanUp(); // xoá tài khoản chưa khớp đã xử lý quá 90 ngày
      while (!stopping && (await handles.fill()) > 0); // trường vừa có tiền tố handle
    }).catch((error) => [{ tenant: { slug: 'mọi trường' }, error }]);
    for (const { tenant, error } of failures) console.error('Dọn phiên đọc, tài khoản chưa khớp, cấp handle lỗi:', tenant.slug, (error as Error).message);
  }
  let done = 0;
  try {
    // Mỗi lượt một lô cho mỗi trường: trường đang nhập nhiều không bắt trường khác chờ.
    const failures = await runner.forEach(async () => {
      if (!stopping) done += await indexer.drain();
      if (!stopping && pageIndexer) done += await pageIndexer.drain(); // toàn văn theo trang, docs/16
    });
    for (const { tenant, error } of failures) console.error('Lập chỉ mục lỗi:', tenant.slug, (error as Error).message);
  } catch (error) {
    console.error('Worker lỗi:', (error as Error).message);
  }
  if (!stopping && done === 0) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, IDLE_MS);
      wake = () => (clearTimeout(timer), resolve());
    });
  }
}
await app.close();
