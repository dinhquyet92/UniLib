import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Database, type Tx } from './database/database.js';
import { sql } from './database/sql.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantContext } from './tenancy/tenant-context.js';
import { TenantDirectory } from './tenancy/tenant-directory.js';

// Bước bắt buộc trước khi xoá một trường: tenancy.purge_tenant() từ chối nếu chưa chạy lệnh này.
const HELP = `Xuất sổ phí phạt và nhật ký kiểm toán của một trường đang rời đi, rồi ghi nhận đã xuất.

  node dist/export.js --truong <mã trường> --thu-muc <thư mục mới>

Trường phải ở trạng thái 'closing' được ít nhất 5 phút. Thư mục chưa được có sẵn.
Không xuất tệp gốc và biểu ghi MARC: xem docs/09-nhieu-truong.md, mục 9.6.
`;
const BATCH = 1_000; // bằng số dòng của FETCH bên dưới

export class ExportError extends Error {}

type Value = string | number | null;
interface Written {
  readonly tep: string;
  readonly soDong: number;
  readonly sha256: string;
}

/** Tệp và dấu "đã xuất" nằm trong một giao dịch: ghi tệp hỏng ở đâu thì trường vẫn chưa được coi là đã xuất. */
export async function exportTenant(app: INestApplicationContext, slug: string, target: string) {
  const tenant = await app.get(TenantDirectory).closing(slug);
  if (!tenant) throw new ExportError(`Không có trường nào mã "${slug}" đã ở trạng thái 'closing' được ít nhất 5 phút`);
  try {
    await mkdir(target, { mode: 0o700 }); // có họ tên, mã sinh viên
  } catch (error) {
    throw new ExportError(`Không tạo được thư mục mới ${target}: ${(error as Error).message}`);
  }
  return app.get(TenantContext).run(tenant, () =>
    app.get(Database).transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '10min', true), set_config('idle_in_transaction_session_timeout', '10min', true)`);
      const [moment] = await tx.query<{ at: Date }>(sql`SELECT now() AS at`);
      // Kèm mã và họ tên, vì mã nội bộ trong CSDL không còn nghĩa gì sau khi xoá trường.
      await tx.query(sql`
        DECLARE so_phi_phat NO SCROLL CURSOR FOR
        SELECT l.id, l.created_at, p.external_id, p.full_name, l.kind, l.amount, l.external_ref, l.loan_id,
               c.external_id AS by_code, c.full_name AS by_name
          FROM circulation.ledger l
          JOIN iam.person p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
          LEFT JOIN iam.person c ON (c.tenant_id, c.id) = (l.tenant_id, l.created_by)
         ORDER BY l.created_at, l.id`);
      let total = 0n;
      const columns = ['ma_but_toan', 'thoi_diem', 'ma_ban_doc', 'ho_ten', 'loai', 'so_tien_vnd', 'ma_giao_dich', 'ma_luot_muon', 'ma_nguoi_ghi', 'nguoi_ghi'];
      const ledger = await write(target, 'so-phi-phat.csv', `\uFEFF${csv(columns)}`, () => tx.query(sql`FETCH 1000 FROM so_phi_phat`), (row) => {
        total += BigInt(row.amount as string);
        const { created_at: at, ...rest } = row;
        return csv([rest.id, (at as Date).toISOString(), rest.external_id, rest.full_name, rest.kind, Number(rest.amount),
          rest.external_ref, rest.loan_id, rest.by_code, rest.by_name] as Value[]);
      });
      await tx.query(sql`
        DECLARE nhat_ky NO SCROLL CURSOR FOR
        SELECT a.id, a.at, a.actor_kind, a.actor_id, p.external_id AS actor_code, p.full_name AS actor_name,
               a.action, a.resource, host(a.ip) AS ip, a.detail
          FROM platform.audit_log a
          LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (a.tenant_id, a.actor_id)
         ORDER BY a.at, a.id`);
      const audit = await write(target, 'nhat-ky.jsonl', '', () => tx.query(sql`FETCH 1000 FROM nhat_ky`), (row) => `${JSON.stringify(row)}\n`);
      const summary = { truong: slug, xuatLuc: moment!.at.toISOString(), soDuPhiPhatVnd: String(total), tep: [ledger, audit] };
      await write(target, 'tom-tat.json', `${JSON.stringify(summary, null, 2)}\n`, async () => [], () => '');
      await markExported(tx);
      return summary;
    }),
  );
}

const markExported = (tx: Tx) => tx.query(sql`SELECT tenancy.mark_exported()`);

/** Ghi từng lô để nhật ký dài không chiếm hết bộ nhớ. fsync rồi mới coi là đã ghi. */
async function write(
  folder: string,
  name: string,
  head: string,
  fetch: () => Promise<Record<string, unknown>[]>,
  line: (row: Record<string, unknown>) => string,
): Promise<Written> {
  const hash = createHash('sha256');
  const file = await open(join(folder, name), 'wx', 0o600);
  try {
    const put = async (text: string) => {
      hash.update(text);
      await file.writeFile(text);
    };
    await put(head);
    let count = 0;
    for (let rows = await fetch(); rows.length > 0; rows = rows.length < BATCH ? [] : await fetch()) {
      await put(rows.map(line).join(''));
      count += rows.length;
    }
    await file.sync();
    return { tep: name, soDong: count, sha256: hash.digest('hex') };
  } finally {
    await file.close();
  }
}

/** Họ tên do bên ngoài nhập: ô bắt đầu bằng = + - @ bị bảng tính coi là công thức nên phải thêm dấu nháy. */
function csv(values: readonly Value[]): string {
  const cell = (value: Value) => {
    if (value === null) return '';
    if (typeof value === 'number') return String(value);
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return `${values.map(cell).join(',')}\r\n`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { truong: { type: 'string' }, 'thu-muc': { type: 'string' } } });
  const { truong, 'thu-muc': folder } = values;
  if (!truong || !folder) throw new ExportError(`Thiếu --truong hoặc --thu-muc\n\n${HELP}`);
  const app = await NestFactory.createApplicationContext(TenancyModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    console.log(JSON.stringify(await exportTenant(app, truong, resolve(folder))));
  } finally {
    await app.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    const { code } = error as { code?: string };
    console.error(error instanceof ExportError || code?.startsWith('ERR_PARSE_ARGS') ? (error as Error).message : error);
    process.exitCode = 1;
  }
}
