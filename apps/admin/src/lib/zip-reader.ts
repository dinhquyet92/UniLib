// Đọc tệp ZIP ngay trong trình duyệt, không gửi nguyên khối lên máy chủ (docs/13, mục 13.4).
// Chỉ đọc mục lục và từng tệp khi cần, nên ZIP vài GB vẫn mở được. Hỗ trợ ZIP64, nén store và deflate.

export interface ZipFile {
  /** Đường dẫn trong ZIP, chuẩn hoá NFC và dùng dấu /. */
  readonly name: string;
  readonly size: number;
  readonly compressedSize: number;
  readonly method: number;
  readonly encrypted: boolean;
  readonly offset: number;
}

export class ZipProblem extends Error {}

const u16 = (v: DataView, at: number) => v.getUint16(at, true);
const u32 = (v: DataView, at: number) => v.getUint32(at, true);
const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));
const view = async (blob: Blob) => new DataView(await blob.arrayBuffer());

/** Mọi tệp trong ZIP, trừ thư mục và tệp ẩn của macOS. */
export async function listZip(file: Blob): Promise<ZipFile[]> {
  const tailSize = Math.min(file.size, 22 + 0xffff + 20);
  const tail = await view(file.slice(file.size - tailSize));
  let end = -1;
  for (let at = tail.byteLength - 22; at >= 0; at--) if (u32(tail, at) === 0x06054b50) { end = at; break; }
  if (end < 0) throw new ZipProblem('Không đọc được tệp ZIP. Hãy nén lại bằng công cụ nén của máy tính.');
  let count = u16(tail, end + 10);
  let size = u32(tail, end + 12);
  let start = u32(tail, end + 16);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    // ZIP64: bản ghi định vị nằm ngay trước phần kết thúc.
    if (end < 20 || u32(tail, end - 20) !== 0x07064b50) throw new ZipProblem('Tệp ZIP bị hỏng');
    const record = await view(file.slice(u64(tail, end - 12), u64(tail, end - 12) + 56));
    if (u32(record, 0) !== 0x06064b50) throw new ZipProblem('Tệp ZIP bị hỏng');
    count = u64(record, 32);
    size = u64(record, 40);
    start = u64(record, 48);
  }
  const dir = await view(file.slice(start, start + size));
  const files: ZipFile[] = [];
  const utf8 = new TextDecoder('utf-8');
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || u32(dir, at) !== 0x02014b50) throw new ZipProblem('Tệp ZIP bị hỏng phần mục lục');
    const flags = u16(dir, at + 8);
    const method = u16(dir, at + 10);
    let compressedSize = u32(dir, at + 20);
    let entrySize = u32(dir, at + 24);
    const nameLength = u16(dir, at + 28);
    const extraLength = u16(dir, at + 30);
    const commentLength = u16(dir, at + 32);
    let offset = u32(dir, at + 42);
    const name = utf8.decode(new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength));
    // Trường bổ sung ZIP64 chỉ chứa những số bị ghi 0xffffffff, theo đúng thứ tự.
    for (let x = at + 46 + nameLength; x < at + 46 + nameLength + extraLength - 4;) {
      const id = u16(dir, x);
      const length = u16(dir, x + 2);
      if (id === 0x0001) {
        let y = x + 4;
        if (entrySize === 0xffffffff) { entrySize = u64(dir, y); y += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(dir, y); y += 8; }
        if (offset === 0xffffffff) offset = u64(dir, y);
      }
      x += 4 + length;
    }
    const clean = name.normalize('NFC').replace(/\\/g, '/');
    if (!clean.endsWith('/') && !clean.startsWith('__MACOSX/') && !clean.split('/').some((part) => part.startsWith('._'))) {
      files.push({ name: clean, size: entrySize, compressedSize, method, encrypted: (flags & 1) === 1, offset });
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** Lấy một tệp ra khỏi ZIP. Giải nén bằng DecompressionStream có sẵn của trình duyệt. */
export async function extract(file: Blob, entry: ZipFile, type = 'application/pdf'): Promise<File> {
  if (entry.encrypted) throw new ZipProblem('Tệp trong ZIP có mật khẩu');
  const head = await view(file.slice(entry.offset, entry.offset + 30));
  if (u32(head, 0) !== 0x04034b50) throw new ZipProblem('Tệp ZIP bị hỏng');
  const from = entry.offset + 30 + u16(head, 26) + u16(head, 28);
  const raw = file.slice(from, from + entry.compressedSize);
  const base = entry.name.split('/').at(-1) ?? entry.name;
  if (entry.method === 0) return new File([raw], base, { type });
  if (entry.method !== 8) throw new ZipProblem('Tệp trong ZIP nén theo kiểu chưa hỗ trợ. Hãy nén lại bằng công cụ nén của máy tính.');
  const data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  if (data.size !== entry.size) throw new ZipProblem('Tệp trong ZIP bị hỏng');
  return new File([data], base, { type });
}

/** Tìm tệp theo tên ở cột tep: đúng đường dẫn, không phân biệt hoa thường; ghi tên không có thư mục thì tìm theo tên nếu chỉ có một. */
export function match(files: readonly ZipFile[], wanted: string): ZipFile | null {
  const key = wanted.normalize('NFC').replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').toLowerCase();
  const exact = files.filter(({ name }) => name.toLowerCase() === key);
  if (exact.length) return exact[0]!;
  if (key.includes('/')) return null;
  const byName = files.filter(({ name }) => (name.split('/').at(-1) ?? '').toLowerCase() === key);
  return byName.length === 1 ? byName[0]! : null;
}
