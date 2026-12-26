import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PageRendering } from './modules/repository/public/page-render.js';
import { RepositoryModule } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

const HELP = `Xoay khoá bọc (KEK): bọc lại mọi khoá dữ liệu bằng phiên bản KEK mới nhất (docs/dac-ta/bao-ve-noi-dung.md, mục 4.1).

  pnpm --filter @unilib/api rewrap-keys [--truong <mã trường>]

Trước khi chạy, thêm content-kek-<phiên bản mới>.key vào thư mục bí mật và GIỮ các phiên bản cũ. Lệnh không đụng tới ảnh trang.
Chạy lại nhiều lần được. Xoá KEK cũ chỉ sau khi lệnh báo không còn tệp nào lỗi, và media-gateway đã nạp KEK mới.
`;

class UsageError extends Error {}

@Module({ imports: [TenancyModule, RepositoryModule] })
class RewrapKeysModule {}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { truong: { type: 'string' } } });
  const app = await NestFactory.createApplicationContext(RewrapKeysModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    let found = false;
    let rewrapped = 0;
    let failed = 0;
    const failures = await app.get(TenantRunner).forEach(async ({ slug }) => {
      if (values.truong && slug !== values.truong) return;
      found = true;
      const result = await app.get(PageRendering, { strict: false }).rewrap();
      rewrapped += result.rewrapped;
      failed += result.failed;
      console.log(JSON.stringify({ truong: slug, ...result }));
    });
    if (!found) throw new UsageError(values.truong ? `Không có trường đang hoạt động nào mã "${values.truong}"` : 'Không có trường nào đang hoạt động');
    console.error(`Đã bọc lại khoá của ${rewrapped} tệp; lỗi: ${failed}`);
    for (const { error } of failures) throw error;
    if (failed) process.exitCode = 1;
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
