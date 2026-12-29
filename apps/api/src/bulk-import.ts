import 'reflect-metadata';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Global, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Database } from './database/database.js';
import { sql } from './database/sql.js';
import { BulkImport, BulkTransferModule } from './modules/bulk-transfer/public.js';
import { FEATURE } from './modules/bulk-transfer/support.js';
import { FeatureFlag, Features } from './modules/events/public/features.js';
import { importPackage, PackageRejected } from './modules/bulk-transfer/import-package.js';
import { Ingestion, RepositoryModule, Uploads } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

// Lệnh nhập gói UniLib SAF lớn (tới 10.000 mục), cho kỹ thuật viên. Cùng một đường với màn hình Nhập/xuất: cùng BulkImport, Uploads, Ingestion.
const HELP = `Nhập một gói UniLib SAF (BagIt) vào trường. Mục nào cũng thành biểu ghi NHÁP, tệp PDF vào ở quyền đọc "closed".

  node dist/bulk-import.js --truong <mã trường> --nguoi <mã người> --goi <thư mục gói> [--ten <tên lần nhập>] [--chi-kiem]

  --nguoi     Mã người (UUID) có vai trò biên mục toàn trường, ghi vào nhật ký là người nhập
  --goi       Thư mục gói, có bagit.txt, manifest-sha256.txt và data/items/
  --chi-kiem  Chỉ kiểm từng mục, không ghi gì
`;

class UsageError extends Error {}

// Lệnh không nạp cả EventsModule (webhook, việc nền) nên tự dựng bộ cờ, chỉ với cờ của tính năng này.
@Global()
@Module({
  providers: [{
    provide: Features,
    inject: [Database],
    useFactory: (db: Database) => {
      const features = new Features(db);
      features.register(new FeatureFlag(FEATURE, 'Nhập/xuất hàng loạt', ''));
      return features;
    },
  }],
  exports: [Features],
})
class CommandFeatures {}

@Module({ imports: [TenancyModule, CommandFeatures, RepositoryModule, BulkTransferModule] })
class BulkImportModule {}

async function main(): Promise<void> {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({ options: { truong: text, nguoi: text, goi: text, ten: text, 'chi-kiem': { type: 'boolean' } } });
  const need = (name: 'truong' | 'nguoi' | 'goi'): string => {
    const value = values[name]?.trim();
    if (!value) throw new UsageError(`Thiếu --${name}`);
    return value;
  };
  const [slug, person, dir] = [need('truong'), need('nguoi'), resolve(need('goi'))];
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(person)) throw new UsageError('--nguoi phải là mã UUID');
  const app = await NestFactory.createApplicationContext(BulkImportModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    let found = false;
    const failures = await app.get(TenantRunner).forEach(async ({ slug: current }) => {
      if (current !== slug) return;
      found = true;
      const [allowed] = await app.get(Database).transaction((tx) =>
        tx.query(sql`
          SELECT 1 FROM iam.role_grant g JOIN iam.person p ON (p.tenant_id, p.id) = (g.tenant_id, g.person_id)
           WHERE g.person_id = ${person} AND g.role = 'cataloger' AND g.library_id IS NULL AND p.status = 'active'
             AND (g.expires_at IS NULL OR g.expires_at > now())`));
      if (!allowed) throw new UsageError('Người này không có vai trò biên mục toàn trường ở trường đó');
      const summary = await importPackage(
        { importer: app.get(BulkImport, { strict: false }), uploads: app.get(Uploads, { strict: false }), ingestion: app.get(Ingestion, { strict: false }) },
        { dir, actorId: person, name: values.ten?.trim() || undefined, dryRun: values['chi-kiem'] === true, log: (line) => console.error(line) },
      );
      console.log(JSON.stringify(summary, null, 2));
      if (summary.error || summary.files.mismatch || summary.files.failed || summary.problems.length) process.exitCode = 2;
    });
    if (!found) throw new UsageError(`Không có trường đang hoạt động nào mã "${slug}"`);
    for (const { error } of failures) throw error;
  } finally {
    await app.close();
  }
}

try {
  await main();
} catch (error) {
  const { code } = error as { code?: string };
  const reply = error instanceof HttpException ? (error.getResponse() as { message?: string; fields?: Record<string, string> }) : null;
  if (error instanceof UsageError || code?.startsWith('ERR_PARSE_ARGS')) console.error(`${(error as Error).message}\n\n${HELP}`);
  else if (error instanceof PackageRejected) console.error(`Không nhận gói: ${error.message}`);
  else if (reply?.fields) console.error(Object.values(reply.fields).join('\n'));
  else console.error(reply?.message ?? error);
  process.exitCode ||= 1;
}
