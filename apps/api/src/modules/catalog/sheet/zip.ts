import { crc32, inflateRawSync } from 'node:zlib';

/** Lỗi của cả tệp, nói được cho thủ thư. */
export class SheetError extends Error {}

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

/**
 * Đọc mục lục ZIP (chỉ đủ cho tệp .xlsx). Không hỗ trợ ZIP64, mã hoá, hay kiểu nén khác ngoài store và deflate.
 * Giới hạn kích thước sau giải nén để tệp "bom nén" không làm đầy bộ nhớ.
 */
export function readZip(data: Buffer): ZipEntry[] {
  const end = findEnd(data);
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new SheetError('Tệp ZIP bị hỏng phần mục lục');
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const compressedSize = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const offset = data.readUInt32LE(at + 42);
    if (flags & 1) throw new SheetError('Tệp có mật khẩu. Hãy bỏ mật khẩu rồi lưu lại.');
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new SheetError('Tệp quá lớn để đọc');
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    entries.push({ name, method, compressedSize, size, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function unzipEntry(data: Buffer, entry: ZipEntry, maxBytes: number): Buffer {
  if (entry.size > maxBytes) throw new SheetError('Tệp có phần dữ liệu quá lớn sau khi giải nén');
  const at = entry.offset;
  if (at + 30 > data.length || data.readUInt32LE(at) !== 0x04034b50) throw new SheetError('Tệp ZIP bị hỏng');
  const start = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
  const raw = data.subarray(start, start + entry.compressedSize);
  if (raw.length !== entry.compressedSize) throw new SheetError('Tệp ZIP bị cắt cụt');
  let out: Buffer;
  if (entry.method === 0) out = Buffer.from(raw);
  else if (entry.method === 8) {
    try {
      out = inflateRawSync(raw, { maxOutputLength: maxBytes });
    } catch {
      throw new SheetError('Tệp có phần dữ liệu hỏng hoặc quá lớn sau khi giải nén');
    }
  } else throw new SheetError('Tệp nén theo kiểu chưa hỗ trợ. Hãy mở bằng Excel hoặc LibreOffice rồi lưu lại dạng .xlsx.');
  if (out.length !== entry.size) throw new SheetError('Tệp ZIP bị hỏng');
  return out;
}

function findEnd(data: Buffer): number {
  const stop = Math.max(0, data.length - 22 - 0xffff);
  for (let at = data.length - 22; at >= stop; at--) {
    if (data.readUInt32LE(at) === 0x06054b50) return at;
  }
  throw new SheetError('Không đọc được tệp: không phải .xlsx hay ZIP');
}

/** ZIP không nén, đủ cho tệp mẫu .xlsx. */
export function writeZip(files: readonly { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // tên UTF-8
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
