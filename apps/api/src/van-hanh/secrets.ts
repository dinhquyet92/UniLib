import { randomBytes } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type SecretResult = 'đã tạo' | 'đã có' | 'đã ghi đè';

/** Ghi bí mật mode 0600, thư mục 0700. Không ghi đè trừ khi được cho phép: mất khoá bọc là không đọc lại được ảnh trang. */
export async function writeSecret(path: string, data: string | Buffer, overwrite = false): Promise<SecretResult> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, data, { mode: 0o600, flag: overwrite ? 'w' : 'wx' });
    return overwrite ? 'đã ghi đè' : 'đã tạo';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'đã có';
    throw error;
  }
}

/** Khoá chủ của cả hệ thống. Khoá của từng trường nằm ở `<dir>/<mã trường>/`. Không ghi đè tệp đã có. */
export async function initSecrets(dir: string): Promise<{ file: string; result: SecretResult }[]> {
  const existing = new Set(await readdir(dir).catch(() => [] as string[]));
  const out: { file: string; result: SecretResult }[] = [];
  const make = async (file: string, data: () => string | Buffer) => out.push({ file, result: await writeSecret(join(dir, file), data()) });
  // Đã có một phiên bản khoá bọc bất kỳ thì không tạo bản 1: tạo thêm sẽ thành "phiên bản mới" ngoài ý muốn.
  if (![...existing].some((name) => /^content-kek-\d+\.key$/.test(name))) await make('content-kek-1.key', () => randomBytes(32));
  else out.push({ file: 'content-kek-<v>.key', result: 'đã có' });
  if (![...existing].some((name) => /^content-cache-\d+\.key$/.test(name))) await make('content-cache-1.key', () => randomBytes(32));
  else out.push({ file: 'content-cache-<v>.key', result: 'đã có' });
  await make('media-gateway-key', () => randomBytes(24).toString('hex'));
  // Khoá để web và admin báo đăng nhập hỏng cho API (POST /v1/auth/failures); không có thì endpoint đóng và nhật ký thiếu các lần hỏng.
  // HMAC nhận ra người đã yêu cầu xoá (đợt E2). KHÔNG xoay và phải sao lưu: mất là không còn nhận ra hồ sơ đã xoá, đổi là coi như chưa từng xoá.
  await make('privacy-key', () => randomBytes(24).toString('hex'));
  await make('auth-failure-key', () => randomBytes(24).toString('hex'));
  return out;
}
