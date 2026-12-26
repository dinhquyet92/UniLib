import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from './config.js';
import { PageRendering } from './modules/repository/public/page-render.js';
import { RepositoryModule } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

const HELP = `Dựng lại ảnh trang mã hoá của bản đọc mới nhất (docs/dac-ta/bao-ve-noi-dung.md, mục 4.3).

  pnpm --filter @unilib/api render-pages [--object <mã tài liệu số>] [--truong <mã trường>]

Xoá bản dựng cũ rồi dựng lại bằng khoá dữ liệu mới. Không có --object thì dựng lại mọi tài liệu của trường; không có --truong thì mọi trường.
Cần thư mục bí mật có content-kek-<phiên bản>.key và FILE_PROCESSOR_IMAGE. Việc nền của worker đã tự dựng tài liệu chưa có bản dựng; lệnh này chỉ để ép dựng lại.
`;

class UsageError extends Error {}

@Module({ imports: [TenancyModule, RepositoryModule] })
class RenderPagesModule {}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { object: { type: 'string' }, truong: { type: 'string' } } });
  if (values.object && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(values.object)) throw new UsageError(`Mã không đúng dạng: ${values.object}`);
  if (!loadConfig().fileProcessor) throw new UsageError('Chưa cấu hình bộ xử lý tệp (FILE_PROCESSOR_IMAGE)');
  const app = await NestFactory.createApplicationContext(RenderPagesModule, { logger: ['error', 'warn'], abortOnError: false });
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
  try {
    let found = false;
    let rendered = 0;
    let failed = 0;
    const failures = await app.get(TenantRunner).forEach(async ({ slug }) => {
      if (values.truong && slug !== values.truong) return;
      found = true;
      const result = await app.get(PageRendering, { strict: false }).force(values.object ?? null, stop.signal);
      rendered += result.rendered;
      failed += result.failed;
      console.log(JSON.stringify({ truong: slug, ...result }));
    });
    if (!found) throw new UsageError(values.truong ? `Không có trường đang hoạt động nào mã "${values.truong}"` : 'Không có trường nào đang hoạt động');
    console.error(`Đã dựng: ${rendered} tài liệu; lỗi: ${failed}`);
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
