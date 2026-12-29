import { type FileHandle, open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Ingestion, PART_BYTES, Uploads, type UploadView } from '../repository/public.js';
import { sha256File, verifyBag } from './bagit.js';
import { MAX_TEXT_BYTES, parseChecksums, parseContents } from './saf.js';
import type { BulkImport, ItemView } from './transfer-import.js';
import { MAX_ITEMS } from './support.js';

/** Gói không nhập được (không phải BagIt, hỏng checksum). Lời báo cho người vận hành. */
export class PackageRejected extends Error {}

export interface ImportSummary {
  readonly job: string;
  readonly items: number;
  readonly created: number;
  readonly duplicate: number;
  readonly error: number;
  readonly files: { readonly verified: number; readonly mismatch: number; readonly failed: number; readonly pending: number };
  readonly problems: readonly string[];
}

const text = async (path: string, required: boolean): Promise<string | null> => {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) {
    if (required) throw new PackageRejected(`Thiếu tệp ${path}`);
    return null;
  }
  if (info.size > MAX_TEXT_BYTES) throw new PackageRejected(`${path} lớn quá 1 MB`);
  return readFile(path, 'utf8');
};

/**
 * Nhập một gói UniLib SAF trong thư mục (lệnh `bulk-import`, gói tới 10.000 mục). Cùng đường với màn hình: BulkImport tạo bản nháp,
 * tệp PDF vào qua Uploads rồi Ingestion (quét virus, kiểm PDF) với quyền đọc `closed`, cuối cùng so SHA-256 của bản gốc trong kho
 * với checksums.sha256. Kiểm cả gói bằng manifest BagIt trước; sai một byte là từ chối cả gói. Mục sai checksum.sha256 hoặc thiếu tệp
 * không được gửi, các mục khác vẫn nhập.
 */
export async function importPackage(
  deps: { importer: BulkImport; uploads: Uploads; ingestion: Ingestion },
  options: { dir: string; actorId: string; name?: string; dryRun?: boolean; log?: (line: string) => void },
): Promise<ImportSummary> {
  const log = options.log ?? (() => undefined);
  const { importer, uploads, ingestion } = deps;
  const bag = await verifyBag(options.dir);
  if (!bag.ok) throw new PackageRejected(`Gói không đạt kiểm BagIt:\n${bag.problems.slice(0, 20).join('\n')}${bag.problems.length > 20 ? `\n… và ${bag.problems.length - 20} lỗi khác` : ''}`);
  const root = join(options.dir, 'data', 'items');
  const names = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (!names.length) throw new PackageRejected('Gói không có mục nào (data/items/ trống).');
  if (names.length > MAX_ITEMS) throw new PackageRejected(`Gói có ${names.length} mục, nhiều hơn ${MAX_ITEMS.toLocaleString('vi')}. Hãy tách gói.`);

  const actor = { actorId: options.actorId };
  const job = options.dryRun ? null : await importer.begin({ name: options.name ?? 'goi-nhap', via: 'cli' }, actor);
  const problems: string[] = [];
  const queue: { item: ItemView; dir: string }[] = [];
  let errors = 0;
  for (const name of names) {
    const dir = join(root, name);
    const body = await readItem(dir, name).catch((error: unknown) => {
      if (!(error instanceof PackageRejected)) throw error;
      problems.push(`${name}: ${error.message}`);
      return null;
    });
    if (!body) {
      errors++;
      continue;
    }
    const item = await importer.addItem(job?.id ?? null, body, actor, { dryRun: options.dryRun === true, limit: MAX_ITEMS });
    log(`${name}: ${item.status}${item.errors.length ? ` (${item.errors.join('; ')})` : ''}`);
    if (item.status === 'error') errors++;
    problems.push(...item.errors.map((line) => `${name}: ${line}`));
    if (item.instanceId && item.status !== 'error') queue.push({ item, dir });
  }
  if (!job) return { job: '', items: names.length, created: queue.filter(({ item }) => item.status === 'created').length, duplicate: queue.filter(({ item }) => item.status === 'duplicate').length, error: errors, files: { verified: 0, mismatch: 0, failed: 0, pending: 0 }, problems };

  for (const { item, dir } of queue) {
    for (const file of item.files) {
      if (file.state !== 'waiting') continue; // đã có (nhập lại) hoặc đang xử lý
      const handle = await open(join(dir, file.name)).catch(() => null);
      if (!handle) continue;
      try {
        const size = (await handle.stat()).size;
        if (size < 1) {
          problems.push(`${item.name}: ${file.name} rỗng`);
          continue;
        }
        const upload = await uploads.begin({ instanceId: item.instanceId! }, { fileName: file.name, size, label: file.label, policy: { level: 'closed' } }, null);
        const done = await send(handle, upload, uploads, ingestion);
        if (done.state !== 'done') problems.push(`${item.name}: ${file.name} không được nhận: ${done.problem ?? 'đã bị huỷ'}`);
      } finally {
        await handle.close();
      }
    }
  }
  const finished = await importer.finish(job.id, actor);
  const fileCount = (state: string) => finished.items.flatMap(({ files }) => files).filter((f) => f.state === state).length;
  for (const item of finished.items) for (const file of item.files) {
    if (file.state === 'checksum_mismatch') problems.push(`${item.name}: ${file.name} sai SHA-256 sau khi vào kho`);
  }
  return {
    job: job.id, items: names.length, created: finished.summary.created, duplicate: finished.summary.duplicate, error: errors,
    files: { verified: fileCount('verified'), mismatch: fileCount('checksum_mismatch'), failed: fileCount('failed'), pending: fileCount('waiting') + fileCount('processing') },
    problems,
  };
}

/** Đọc một thư mục mục và đối chiếu từng tệp ORIGINAL với checksums.sha256 trên đĩa. */
async function readItem(dir: string, name: string) {
  const dublinCore = await text(join(dir, 'dublin_core.xml'), true);
  const contents = (await text(join(dir, 'contents'), false)) ?? '';
  const unilib = await text(join(dir, 'metadata_unilib.json'), false);
  const sums = parseChecksums((await text(join(dir, 'checksums.sha256'), true))!);
  let lines;
  try {
    lines = parseContents(contents);
  } catch (error) {
    throw new PackageRejected((error as Error).message);
  }
  const files: { name: string; sha256: string }[] = [];
  for (const { name: file, bundle } of lines) {
    if (bundle !== 'ORIGINAL') continue;
    const expected = sums.get(file);
    if (!expected) throw new PackageRejected(`checksums.sha256 không có tệp ${file}`);
    const actual = await sha256File(join(dir, file)).catch(() => null);
    if (actual === null) throw new PackageRejected(`Thiếu tệp ${file}`);
    if (actual !== expected) throw new PackageRejected(`Sai checksum tệp ${file}: không nhập mục này`);
    files.push({ name: file, sha256: actual });
  }
  return { name, dublinCore, contents, unilib, files };
}

/** Gửi từng phần như trình duyệt rồi tự quét ngay thay vì chờ worker (như lệnh ingest). */
async function send(file: FileHandle, upload: UploadView, uploads: Uploads, ingestion: Ingestion): Promise<UploadView> {
  let now = upload;
  for (let n = 1; (n - 1) * PART_BYTES < upload.size && now.state === 'receiving'; n++) {
    const at = (n - 1) * PART_BYTES;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(PART_BYTES, upload.size - at)), 0, undefined, at);
    now = await uploads.receive(upload.id, n, buffer.subarray(0, bytesRead), null);
  }
  if (now.state === 'receiving') now = await uploads.finish(upload.id, null);
  while (now.state === 'queued' || now.state === 'scanning' || now.state === 'storing') {
    if (!(await ingestion.next(new AbortController().signal, upload.id))) await new Promise((resolve) => setTimeout(resolve, 500));
    now = await uploads.get(upload.id, null);
  }
  return now;
}
