import { mkdir, stat, statfs } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/** Thư mục chứa gói xuất, đặt bằng biến môi trường BULK_DIR (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6). */
export class BulkDirError extends Error {}

const SLUG = /^[a-z][a-z0-9]{1,20}$/;
/** Chừa chỗ cho tệp metadata, manifest và để ổ không đầy tới mức hỏng các việc khác. */
const RESERVE_BYTES = 64 * 1024 * 1024;

/** Thư mục gói xuất hàng loạt (đường dẫn tuyệt đối trên máy chạy worker, quyền 0700, ngoài thư mục web). Không đặt: chưa xuất gói được. */
export const bulkDir = (env: NodeJS.ProcessEnv = process.env): string | null => env.BULK_DIR?.trim() || null;

/**
 * Thư mục riêng cho một lần xuất, mỗi trường một thư mục con. BULK_DIR phải là đường dẫn tuyệt đối, chủ sở hữu duy nhất
 * (quyền 0700, không ai khác đọc được), nằm ngoài thư mục web, và còn đủ chỗ cho `needBytes`.
 */
export async function prepareJobDir(slug: string, jobId: string, needBytes: number, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const root = bulkDir(env);
  if (!root) throw new BulkDirError('Chưa đặt BULK_DIR nên chưa xuất gói được. Hãy báo người quản trị máy chủ.');
  if (!isAbsolute(root)) throw new BulkDirError('BULK_DIR phải là đường dẫn tuyệt đối.');
  if (!SLUG.test(slug)) throw new BulkDirError('Mã trường không hợp lệ.');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await stat(root);
  if (!info.isDirectory()) throw new BulkDirError('BULK_DIR không phải thư mục.');
  if (info.mode & 0o077) throw new BulkDirError('BULK_DIR phải có quyền 0700 (chỉ chủ sở hữu truy cập được). Hãy báo người quản trị máy chủ.');
  const space = await statfs(root);
  const free = space.bavail * space.bsize;
  if (free < needBytes + RESERVE_BYTES) {
    throw new BulkDirError(`Thư mục xuất không đủ chỗ: cần khoảng ${mb(needBytes + RESERVE_BYTES)}, còn ${mb(free)}.`);
  }
  const dir = join(root, slug, jobId);
  await mkdir(join(root, slug), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  return dir;
}
const mb = (bytes: number) => `${Math.ceil(bytes / 1024 / 1024).toLocaleString('vi-VN')} MB`;
