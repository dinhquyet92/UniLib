/** Phần chữ nghĩa của SIP2 2.00: checksum, trường cố định, trường thay đổi, ngày giờ. */

export function checksum(bytes: Uint8Array): string {
  let sum = 0;
  for (const byte of bytes) sum += byte;
  return (-sum & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

export interface Frame {
  /** Tin đã bỏ AY và AZ. */
  readonly body: string;
  /** Số thứ tự AY, nếu có. */
  readonly seq: string | null;
  readonly check: 'none' | 'ok' | 'bad';
}

/** `line`: một tin, không có CR/LF. Checksum tính trên byte nhận được. */
export function parseFrame(line: Buffer): Frame {
  // latin1: mỗi byte một ký tự, nên vị trí trong chuỗi là vị trí byte.
  const match = /(?:AY(\d))?AZ([0-9A-Fa-f]{4})$/.exec(line.toString('latin1'));
  if (!match) return { body: line.toString('utf8'), seq: null, check: 'none' };
  const ok = checksum(line.subarray(0, line.length - 4)) === match[2]!.toUpperCase();
  return { body: line.subarray(0, match.index).toString('utf8'), seq: match[1] ?? null, check: ok ? 'ok' : 'bad' };
}

/** Thêm AY/AZ (khi cần) và CR. */
export function seal(body: Buffer, seq: string | null, checked: boolean): Buffer {
  if (!checked) return Buffer.concat([body, Buffer.from('\r')]);
  const head = Buffer.concat([body, Buffer.from(seq === null ? 'AZ' : `AY${seq}AZ`)]);
  return Buffer.concat([head, Buffer.from(`${checksum(head)}\r`)]);
}

export function encode(text: string, encoding: 'utf-8' | 'ascii'): Buffer {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '?');
  return Buffer.from(plain, 'ascii');
}

/** Trường thay đổi sau `fixed` ký tự cố định (không kể 2 ký tự mã lệnh). Trường lặp thì nối bằng "\n". */
export function fieldsOf(body: string, fixed: number): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of body.slice(2 + fixed).split('|')) {
    if (part.length < 2) continue;
    const id = part.slice(0, 2);
    const value = part.slice(2);
    fields[id] = id in fields ? `${fields[id]}\n${value}` : value;
  }
  return fields;
}

/** Không cho dữ liệu chen dấu phân cách hay xuống dòng vào tin. */
export const clean = (value: string, max = 255) => value.normalize('NFC').replace(/[|\p{Cc}\u2028\u2029]+/gu, ' ').slice(0, max);

/** Trường có giá trị `undefined` thì bỏ. */
export function message(fixed: string, fields: [id: string, value: string | undefined][]): string {
  return fixed + fields.map(([id, value]) => (value === undefined ? '' : `${id}${clean(value)}|`)).join('');
}

function parts(date: Date, timeZone: string) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  return Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value])) as Record<Intl.DateTimeFormatPartTypes, string>;
}

/** 18 ký tự "YYYYMMDD    HHMMSS" theo giờ địa phương. */
export function sipDate(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${p.year}${p.month}${p.day}    ${p.hour}${p.minute}${p.second}`;
}

/** Hạn trả trong AH: trạm in nguyên văn cho bạn đọc nên chọn dạng dễ đọc "dd/mm/yyyy HH:MM", không dùng dạng 18 ký tự. */
export function dueDate(iso: string | null, timeZone: string): string {
  const date = new Date(iso ?? '');
  if (Number.isNaN(date.getTime())) return '';
  const p = parts(date, timeZone);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}
