import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { checksumLines, parseChecksums } from './saf.js';

/**
 * BagIt tối thiểu (RFC 8493, mới đọc qua hiểu biết chung, chưa đối chiếu văn bản): bagit.txt, manifest-sha256.txt, bag-info.txt,
 * mọi dữ liệu nằm dưới data/. Đủ để một người không có UniLib vẫn kiểm được gói bằng `sha256sum -c manifest-sha256.txt`.
 */
export const BAGIT_TXT = 'BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n';

export interface Payload { readonly path: string; readonly sha256: string; readonly bytes: number }

export const manifestText = (payload: readonly Payload[]) => checksumLines(payload.map(({ path, sha256 }) => ({ name: path, sha256 })));

export function bagInfo(info: Record<string, string>, payload: readonly Payload[]): string {
  const bytes = payload.reduce((sum, { bytes: n }) => sum + n, 0);
  const lines = Object.entries({ ...info, 'Payload-Oxum': `${bytes}.${payload.length}` }).map(([key, value]) => `${key}: ${value.replace(/[\r\n]+/g, ' ')}`);
  return lines.join('\n') + '\n';
}

export const sha256File = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

async function walk(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(path)));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

export interface BagReport { readonly ok: boolean; readonly problems: string[]; readonly files: number }

/** Kiểm một gói BagIt: mọi tệp trong manifest còn đó và đúng SHA-256, và data/ không có tệp thừa. */
export async function verifyBag(dir: string): Promise<BagReport> {
  const problems: string[] = [];
  const manifest = await readFile(join(dir, 'manifest-sha256.txt'), 'utf8').catch(() => null);
  if (manifest === null) return { ok: false, problems: ['Không thấy manifest-sha256.txt'], files: 0 };
  if (!(await readFile(join(dir, 'bagit.txt'), 'utf8').catch(() => '')).startsWith('BagIt-Version:')) problems.push('Không thấy bagit.txt hợp lệ');
  const expected = parseChecksums(manifest);
  for (const [path, sha256] of expected) {
    if (path.split('/').includes('..') || path.startsWith('/')) {
      problems.push(`Đường dẫn không hợp lệ trong manifest: ${path}`);
      continue;
    }
    const file = join(dir, ...path.split('/'));
    if (!(await stat(file).then((s) => s.isFile(), () => false))) problems.push(`Thiếu tệp ${path}`);
    else if ((await sha256File(file)) !== sha256) problems.push(`Sai SHA-256: ${path}`);
  }
  const actual = (await walk(join(dir, 'data')).catch(() => [])).map((file) => relative(dir, file).split(sep).join('/'));
  for (const path of actual) if (!expected.has(path)) problems.push(`Tệp không có trong manifest: ${path}`);
  return { ok: problems.length === 0, problems, files: expected.size };
}
