import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from './config.js';
import { Reprocessing } from './modules/repository/public/reprocess.js';
import { RepositoryModule } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

const HELP = `Làm sạch và OCR các tài liệu đã vào kho khi chưa có bộ xử lý cách ly.

  node dist/reprocess.js --truong <mã trường> [--toi-da <số tài liệu, mặc định 100>] [--chi-xem]

Lệnh chỉ xếp hàng, worker mới xử lý. Mỗi tài liệu thêm một phiên bản, nên tốn thêm dung lượng bằng bản gốc và bản đọc.
Chạy lại nhiều lần được. --chi-xem chỉ liệt kê, không xếp hàng.
`;

class UsageError extends Error {}

@Module({ imports: [TenancyModule, RepositoryModule] })
class ReprocessModule {}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { truong: { type: 'string' }, 'toi-da': { type: 'string' }, 'chi-xem': { type: 'boolean' } } });
  const limit = Number(values['toi-da'] ?? 100);
  if (!values.truong) throw new UsageError('Thiếu --truong');
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new UsageError('--toi-da là số nguyên từ 1 đến 10000');
  if (!loadConfig().fileProcessor) throw new UsageError('Chưa cấu hình bộ xử lý tệp (FILE_PROCESSOR_IMAGE), xử lý lại sẽ không làm gì thêm');
  const app = await NestFactory.createApplicationContext(ReprocessModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    let found = false;
    const failures = await app.get(TenantRunner).forEach(async ({ slug }) => {
      if (slug !== values.truong) return;
      found = true;
      const reprocessing = app.get(Reprocessing, { strict: false });
      const pending = await reprocessing.pending(limit);
      for (const item of pending) {
        if (!values['chi-xem']) await reprocessing.queue(item);
        console.log(JSON.stringify({ taiLieuSo: item.objectId, tep: item.fileName, dungLuong: item.size }));
      }
      console.error(`${values['chi-xem'] ? 'Cần xử lý lại' : 'Đã xếp hàng'}: ${pending.length} tài liệu`);
    });
    if (!found) throw new UsageError(`Không có trường đang hoạt động nào mã "${values.truong}"`);
    for (const { error } of failures) throw error;
  } finally {
    await app.close();
  }
}

try {
  await main();
} catch (error) {
  const { code } = error as { code?: string };
  if (error instanceof UsageError || code?.startsWith('ERR_PARSE_ARGS')) console.error(`${(error as Error).message}\n\n${HELP}`);
  else console.error(error);
  process.exitCode = 1;
}
