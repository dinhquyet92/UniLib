import 'reflect-metadata';
import { type FileHandle, open } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Database } from './database/database.js';
import { sql } from './database/sql.js';
import { Ingestion, PART_BYTES, RepositoryModule, Uploads, type UploadView } from './modules/repository/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

// Lệnh nạp một PDF, cho kỹ thuật viên. Đi đúng một đường với màn hình thủ thư: cùng Uploads, cùng Ingestion.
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
/** Mục nào của quyền đọc ứng với tham số nào, để báo lỗi đúng chỗ. */
const FLAGS: Record<string, string> = {
  level: 'muc', basis: 'can-cu', licenceName: 'giay-phep', label: 'nhan', validFrom: 'tu', validUntil: 'den', embargoUntil: 'embargo',
  concurrentLimit: 'so-nguoi', allowDownload: 'tai-ve', affiliations: 'nhom', onsiteOnly: 'tai-cho', file: 'tep',
};

class UsageError extends Error {}
class RejectedError extends Error {}

@Module({ imports: [TenancyModule, RepositoryModule] })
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
  const uuid = (value: string) => {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new UsageError(`Mã không đúng dạng: ${value}`);
    return value;
  };
  const base = { slug: need('truong'), path: need('tep') };
  if (values['phien-ban-moi-cua']) return { ...base, target: { objectId: uuid(values['phien-ban-moi-cua']) }, label: undefined, policy: undefined };
  return {
    ...base,
    target: { instanceId: uuid(need('bieu-ghi')) },
    label: values.nhan?.trim() || 'Toàn văn',
    policy: {
      level: need('muc'), basis: need('can-cu'), licenceName: need('giay-phep'), allowDownload: values['tai-ve'] ?? false,
      concurrentLimit: values['so-nguoi'] === undefined ? null : Number(values['so-nguoi']), validFrom: values.tu, validUntil: values.den,
      affiliations: values.nhom?.split(',').map((item) => item.trim()) ?? null, onsiteOnly: values['tai-cho'] ?? false, embargoUntil: values.embargo,
    },
  };
}

async function main(): Promise<void> {
  const order = read(process.argv.slice(2));
  const file = await open(order.path).catch(() => null);
  const size = file ? await file.stat() : null;
  if (!file || !size?.isFile()) throw new UsageError(`Không đọc được tệp ${order.path}`);
  const app = await NestFactory.createApplicationContext(IngestModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    let found = false;
    const failures = await app.get(TenantRunner).forEach(async ({ slug }) => {
      if (slug !== order.slug) return;
      found = true;
      const [uploads, ingestion] = [app.get(Uploads, { strict: false }), app.get(Ingestion, { strict: false })];
      const { target, label, policy } = order;
      const upload = await uploads.begin(target, { fileName: basename(order.path), size: size.size, label, policy }, null);
      const done = await send(file, upload, uploads, ingestion);
      if (done.state !== 'done') throw new RejectedError(done.problem ?? 'Lượt nạp đã bị huỷ');
      const [info] = await app.get(Database).transaction((tx) =>
        tx.query<{ version: number; pages: number; sha256: string; hasText: boolean }>(sql`
          SELECT f.version, f.page_count AS pages, encode(f.sha256, 'hex') AS sha256, f.has_text AS "hasText"
            FROM repository.upload u JOIN repository.file f
              ON (f.tenant_id, f.digital_object_id, f.version, f.role) = (u.tenant_id, u.digital_object_id, u.version, 'reading')
           WHERE u.id = ${done.id}`));
      if (!info) throw new Error('Không thấy tệp vừa nạp');
      console.log(JSON.stringify({ taiLieuSo: done.objectId, phienBan: info.version, soTrang: info.pages, sha256: info.sha256 }));
      if (!info.hasText) console.error('Lưu ý: tệp không có lớp văn bản. Trình đọc màn hình không đọc được và không tìm được trong tài liệu; cần OCR.');
    });
    if (!found) throw new UsageError(`Không có trường đang hoạt động nào mã "${order.slug}"`);
    for (const { error } of failures) throw error;
  } finally {
    await file.close();
    await app.close();
  }
}

/** Gửi từng phần như trình duyệt, rồi tự quét ngay thay vì chờ worker. Worker nhận trước thì chờ nó làm xong. */
async function send(file: FileHandle, upload: UploadView, uploads: Uploads, ingestion: Ingestion): Promise<UploadView> {
  let now = upload;
  for (let n = 1; (n - 1) * PART_BYTES < upload.size && now.state === 'receiving'; n++) {
    const at = (n - 1) * PART_BYTES;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(PART_BYTES, upload.size - at)), 0, undefined, at);
    now = await uploads.receive(upload.id, n, buffer.subarray(0, bytesRead), null);
  }
  if (now.state === 'receiving') now = await uploads.finish(upload.id, null);
  let told = '';
  while (now.state === 'queued' || now.state === 'scanning' || now.state === 'storing') {
    if (!(await ingestion.next(new AbortController().signal, upload.id))) await new Promise((resolve) => setTimeout(resolve, 500));
    now = await uploads.get(upload.id, null);
    if (now.problem && now.problem !== told && now.state === 'queued') console.error((told = now.problem));
  }
  return now;
}

try {
  await main();
} catch (error) {
  const { code } = error as { code?: string };
  const reply = error instanceof HttpException ? (error.getResponse() as { message?: string; fields?: Record<string, string> }) : null;
  if (error instanceof UsageError || code?.startsWith('ERR_PARSE_ARGS')) console.error(`${(error as Error).message}\n\n${HELP}`);
  else if (error instanceof RejectedError) console.error(`Không nhận tệp: ${error.message}`);
  else if (reply?.fields) console.error(Object.entries(reply.fields).map(([name, text]) => `--${FLAGS[name] ?? name}: ${text}`).join('\n') + `\n\n${HELP}`);
  else if (error instanceof HttpException && error.getStatus() === 404) console.error('Trường này không có biểu ghi hay tài liệu số đó');
  else console.error(reply?.message ?? error);
  process.exitCode = 1;
}
