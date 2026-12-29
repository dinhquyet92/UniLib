/**
 * Đọc gói UniLib SAF do trình duyệt chọn (thư mục có bagit.txt, manifest-sha256.txt, data/items/<mục>/...). Chạy ở trình duyệt:
 * gói không bao giờ gửi nguyên khối lên máy chủ. Mỗi tệp bản gốc được băm SHA-256 và đối chiếu với checksums.sha256 của mục
 * TRƯỚC khi gửi; máy chủ so lại SHA-256 sau khi tệp vào kho.
 */
export interface PackageItem {
  readonly name: string;
  readonly files: ReadonlyMap<string, File>;
}
export interface Grouped {
  readonly items: PackageItem[];
  readonly problems: string[];
}

const MAX_TEXT = 1_000_000;

/** Gom các tệp theo mục. Chọn đúng thư mục gói (thư mục chứa bagit.txt). */
export function groupItems(files: readonly File[]): Grouped {
  const problems: string[] = [];
  const rel = (file: File) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
  const parts = files.map((file) => ({ file, path: rel(file).split('/') }));
  if (!parts.some(({ path }) => path.length === 2 && path[1] === 'bagit.txt')) problems.push('Không thấy bagit.txt: hãy chọn đúng thư mục gói (thư mục chứa bagit.txt và data).');
  if (!parts.some(({ path }) => path.length === 2 && path[1] === 'manifest-sha256.txt')) problems.push('Không thấy manifest-sha256.txt.');
  const byName = new Map<string, Map<string, File>>();
  for (const { file, path } of parts) {
    if (path.length === 5 && path[1] === 'data' && path[2] === 'items') {
      const [, , , name = '', fileName = ''] = path;
      if (!byName.has(name)) byName.set(name, new Map());
      byName.get(name)!.set(fileName, file);
    }
  }
  const items = [...byName].sort(([a], [b]) => a.localeCompare(b)).map(([name, map]) => ({ name, files: map }));
  if (!items.length && !problems.length) problems.push('Gói không có mục nào (data/items/ trống).');
  return { items, problems };
}

const safeName = (name: string) => name.length > 0 && name.length <= 200 && !/[\\/\u0000-\u001f]/.test(name) && !name.startsWith('.');

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type Verdict = 'ok' | 'missing' | 'checksum';
export interface CheckedFile { readonly name: string; readonly file: File | null; readonly sha256: string | null; readonly verdict: Verdict }
export interface CheckedItem {
  readonly name: string;
  readonly dublinCore: string | null;
  readonly contents: string;
  readonly unilib: string | null;
  readonly files: CheckedFile[];
  /** Lỗi chặn mục này, chưa cần hỏi máy chủ. */
  readonly problems: string[];
}

const text = async (file: File | undefined): Promise<string | null> => {
  if (!file) return null;
  if (file.size > MAX_TEXT) throw new Error(`${file.name} lớn quá 1 MB`);
  return file.text();
};

/** Đọc ba tệp văn bản của mục, băm từng tệp bản gốc và so với checksums.sha256. */
export async function checkItem(item: PackageItem, onFile?: (name: string) => void): Promise<CheckedItem> {
  const problems: string[] = [];
  let dublinCore: string | null = null;
  let contents = '';
  let unilib: string | null = null;
  let sums = new Map<string, string>();
  try {
    dublinCore = await text(item.files.get('dublin_core.xml'));
    contents = (await text(item.files.get('contents'))) ?? '';
    unilib = await text(item.files.get('metadata_unilib.json'));
    const checksums = await text(item.files.get('checksums.sha256'));
    if (dublinCore === null) problems.push('Thiếu dublin_core.xml');
    if (checksums === null) problems.push('Thiếu checksums.sha256');
    for (const line of (checksums ?? '').split(/\r?\n/)) {
      const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line);
      if (match) sums.set(match[2]!, match[1]!.toLowerCase());
    }
  } catch (error) {
    problems.push((error as Error).message);
    sums = new Map();
  }
  const files: CheckedFile[] = [];
  for (const line of contents.replace(/^\ufeff/, '').split(/\r?\n/).filter((l) => l.trim())) {
    const [name = '', ...rest] = line.split('\t');
    const bundle = rest.find((part) => part.startsWith('bundle:'))?.slice(7).trim().toUpperCase() || 'ORIGINAL';
    if (bundle !== 'ORIGINAL') continue; // bản đọc được dựng lại khi nhập
    if (!safeName(name)) {
      problems.push(`Tên tệp “${name.slice(0, 60)}” trong contents không hợp lệ`);
      continue;
    }
    const file = item.files.get(name) ?? null;
    const expected = sums.get(name) ?? null;
    if (!file) files.push({ name, file: null, sha256: null, verdict: 'missing' });
    else if (!expected) files.push({ name, file, sha256: null, verdict: 'checksum' });
    else {
      onFile?.(name);
      const actual = await sha256Hex(file);
      files.push({ name, file, sha256: actual, verdict: actual === expected ? 'ok' : 'checksum' });
    }
  }
  return { name: item.name, dublinCore, contents, unilib, files, problems };
}

export const blocked = (checked: CheckedItem): string | null => {
  if (checked.problems.length) return checked.problems[0]!;
  const missing = checked.files.find(({ verdict }) => verdict === 'missing');
  if (missing) return `Thiếu tệp ${missing.name}`;
  const wrong = checked.files.find(({ verdict }) => verdict === 'checksum');
  if (wrong) return `Sai hoặc thiếu checksum của ${wrong.name}`;
  return null;
};
