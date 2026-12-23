import 'reflect-metadata';
import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Database } from './database/database.js';
import { AccessModule, type Level, Policies, today } from './modules/access/public.js';
import { Ingestion, RejectedFileError, RepositoryModule } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

// Lệnh nạp một PDF cho nhân viên, tạm dùng tới khi có màn hình quản trị.
const HELP = `Nạp một tệp PDF và đặt quyền đọc.

  node dist/ingest.js --truong <mã trường> --bieu-ghi <mã biểu ghi> --tep <tệp.pdf> --muc <mức> --can-cu <căn cứ> --giay-phep <tên>
  node dist/ingest.js --truong <mã trường> --phien-ban-moi-cua <mã tài liệu số> --tep <tệp.pdf>

  --muc         open | authenticated | read_online | controlled_loan | closed
  --can-cu      open_licence | public_domain | author_grant | publisher_contract | statutory_exception
  --giay-phep   Tên giấy phép hoặc số hợp đồng
  --nhan        Tên hiện cho bạn đọc (mặc định "Toàn văn")
  --tu, --den   Thời hạn giấy phép, YYYY-MM-DD. --den không gồm ngày đó. Mặc định: từ hôm nay, không thời hạn
  --embargo     Ngày bắt đầu cho đọc, YYYY-MM-DD
  --so-nguoi    Số người đọc cùng lúc, bắt buộc với controlled_loan
  --tai-ve      Giấy phép cho tải về (chỉ có tác dụng với mức authenticated)
  --nhom        Chỉ các nhóm này, ví dụ lecturer,postgraduate
  --tai-cho     Chỉ đọc trong mạng thư viện
`;
const LEVELS = ['open', 'authenticated', 'read_online', 'controlled_loan', 'closed'];
const BASES = ['open_licence', 'public_domain', 'author_grant', 'publisher_contract', 'statutory_exception'];
const GROUPS = ['undergraduate', 'postgraduate', 'lecturer', 'staff', 'alumni', 'guest'];

class UsageError extends Error {}

@Module({ imports: [TenancyModule, RepositoryModule, AccessModule] })
class IngestModule {}

function read(args: string[]) {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({
    args,
    options: {
      truong: text, 'bieu-ghi': text, 'phien-ban-moi-cua': text, tep: text, nhan: text, muc: text, 'can-cu': text,
      'giay-phep': text, tu: text, den: text, embargo: text, 'so-nguoi': text, nhom: text,
      'tai-ve': { type: 'boolean' }, 'tai-cho': { type: 'boolean' },
    },
  });
  const need = (name: 'truong' | 'tep' | 'bieu-ghi' | 'muc' | 'can-cu' | 'giay-phep'): string => {
    const value = values[name]?.trim();
    if (!value) throw new UsageError(`Thiếu --${name}`);
    return value;
  };
  const oneOf = (name: 'muc' | 'can-cu', allowed: string[]) => {
    const value = need(name);
    if (!allowed.includes(value)) throw new UsageError(`--${name} phải là một trong: ${allowed.join(', ')}`);
    return value;
  };
  const uuid = (value: string) => {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new UsageError(`Mã không đúng dạng: ${value}`);
    return value;
  };
  const day = (value: string | undefined) => {
    if (value === undefined) return null;
    if (!/^\d{4}-\d\d-\d\d$/.test(value) || Number.isNaN(Date.parse(value))) throw new UsageError(`Ngày sai: ${value}`);
    return value;
  };
  const base = { slug: need('truong'), path: need('tep') };
  if (values['phien-ban-moi-cua']) return { ...base, objectId: uuid(values['phien-ban-moi-cua']), target: null, policy: null };

  const level = oneOf('muc', LEVELS) as Level;
  const limit = values['so-nguoi'] === undefined ? null : Number(values['so-nguoi']);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) throw new UsageError('--so-nguoi phải là số nguyên dương');
  if (level === 'controlled_loan' && limit === null) throw new UsageError('Mức controlled_loan cần --so-nguoi');
  if (level !== 'controlled_loan' && limit !== null) throw new UsageError('--so-nguoi chỉ dùng với mức controlled_loan');
  const affiliations = values.nhom?.split(',').map((item) => item.trim()) ?? null;
  if (affiliations?.some((item) => !GROUPS.includes(item))) throw new UsageError(`--nhom chỉ nhận: ${GROUPS.join(', ')}`);
  const [from, until] = [day(values.tu) ?? today(), day(values.den)];
  if (until !== null && until <= from) throw new UsageError('--den phải sau --tu');
  return {
    ...base,
    objectId: null,
    target: { instanceId: uuid(need('bieu-ghi')), label: values.nhan?.trim() || 'Toàn văn' },
    policy: {
      level,
      licence: {
        name: need('giay-phep'), basis: oneOf('can-cu', BASES), allowDownload: values['tai-ve'] ?? false,
        concurrentLimit: limit, from, until,
      },
      affiliations,
      onsiteOnly: values['tai-cho'] ?? false,
      embargoUntil: day(values.embargo),
    },
  };
}

async function main(): Promise<void> {
  const order = read(process.argv.slice(2));
  if (!(await stat(order.path).catch(() => null))?.isFile()) throw new UsageError(`Không đọc được tệp ${order.path}`);
  const app = await NestFactory.createApplicationContext(IngestModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    let found = false;
    const failures = await app.get(TenantRunner).forEach(async ({ slug }) => {
      if (slug !== order.slug) return;
      found = true;
      const [ingestion, policies] = [app.get(Ingestion, { strict: false }), app.get(Policies, { strict: false })];
      const file = await ingestion.store(await readFile(order.path), order.objectId);
      await app.get(Database).transaction(async () => {
        await ingestion.record(file, order.target);
        if (order.policy) await policies.create(file.objectId, order.policy);
      });
      console.log(JSON.stringify({ taiLieuSo: file.objectId, phienBan: file.version, soTrang: file.pages, sha256: file.sha256.toString('hex') }));
      if (!file.hasText) console.error('Lưu ý: tệp không có lớp văn bản. Trình đọc màn hình không đọc được và không tìm được trong tài liệu; cần OCR.');
    });
    if (!found) throw new UsageError(`Không có trường đang hoạt động nào mã "${order.slug}"`);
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
  else if (error instanceof RejectedFileError) console.error(`Không nhận tệp: ${error.message}`);
  else if (code === '23503') console.error('Trường này không có biểu ghi đó');
  else console.error(error);
  process.exitCode = 1;
}
