import { checkRecord, isControlTag, isData, MarcError, type MarcField, type MarcRecord } from './record.js';

const FIELD_END = 0x1e;
const RECORD_END = 0x1d;
const SUBFIELD = '\u001f';

export interface ParsedRecord {
  readonly record: MarcRecord | null;
  readonly errors: string[];
  readonly warnings: string[];
}

/** Đọc từng biểu ghi một; biểu ghi hỏng không làm mất các biểu ghi sau. */
export function parseIso2709(data: Uint8Array, limit: number): ParsedRecord[] {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const parsed: ParsedRecord[] = [];
  let at = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
  while (at < bytes.length && parsed.length < limit) {
    // Nhiều phần mềm chèn xuống dòng giữa các biểu ghi.
    if ([0x0a, 0x0d, 0x20, 0x00, 0x1a].includes(bytes[at] as number)) {
      at++;
      continue;
    }
    const end = bytes.indexOf(RECORD_END, at);
    const warnings: string[] = [];
    try {
      if (end < 0) throw new MarcError('Tệp bị cắt ngang: thiếu dấu kết thúc biểu ghi');
      const record = parseOne(bytes.subarray(at, end), warnings);
      parsed.push({ record, errors: checkRecord(record), warnings });
    } catch (error) {
      if (!(error instanceof MarcError)) throw error;
      parsed.push({ record: null, errors: [error.message], warnings });
    }
    if (end < 0) break;
    at = end + 1;
  }
  return parsed;
}

function parseOne(bytes: Buffer, warnings: string[]): MarcRecord {
  const leader = bytes.toString('latin1', 0, 24);
  const base = Number(leader.slice(12, 17));
  if (leader.length < 24 || !/^\d{5}$/.test(leader.slice(12, 17)) || base < 25) {
    throw new MarcError('Không đọc được đầu biểu, có thể tệp không phải ISO 2709');
  }
  const directoryEnd = bytes.indexOf(FIELD_END, 24);
  const directory = bytes.toString('latin1', 24, Math.max(24, directoryEnd));
  if (directoryEnd < 0 || !/^([0-9A-Za-z]{3}\d{9})*$/.test(directory)) throw new MarcError('Bảng thư mục của biểu ghi bị hỏng');

  const entries = [...directory.matchAll(/(.{3})(\d{4})(\d{5})/g)].map(([, tag, length, start]) => ({
    tag: tag as string,
    from: base + Number(start),
    to: base + Number(start) + Number(length) - 1,
  }));
  let parts: Buffer[];
  const exact =
    base === directoryEnd + 1 &&
    entries.every(({ from, to }) => bytes[to] === FIELD_END && bytes.indexOf(FIELD_END, from) === to);
  if (exact) {
    parts = entries.map(({ from, to }) => bytes.subarray(from, to));
  } else {
    // Lỗi hay gặp: phần mềm cũ đếm ký tự thay vì byte, nên vị trí sai với tiếng Việt.
    parts = [];
    for (let from = directoryEnd + 1; from < bytes.length; ) {
      const to = bytes.indexOf(FIELD_END, from);
      parts.push(bytes.subarray(from, to < 0 ? bytes.length : to));
      from = to < 0 ? bytes.length : to + 1;
    }
    if (parts.length !== entries.length) throw new MarcError('Bảng thư mục không khớp với nội dung biểu ghi');
    warnings.push('Bảng thư mục ghi sai vị trí, đã đọc theo dấu phân cách');
  }

  const declaredUtf8 = leader[9] === 'a';
  const fields = parts.map((part, i): MarcField => {
    const { tag } = entries[i]!;
    const text = decode(part, tag, declaredUtf8);
    if (isControlTag(tag)) return { tag, value: text };
    const [indicators = '', ...rest] = text.split(SUBFIELD);
    if (indicators.length !== 2) throw new MarcError(`Trường ${tag}: thiếu chỉ thị hoặc dấu trường con`);
    if (rest.includes('')) throw new MarcError(`Trường ${tag}: có trường con không mã`);
    return {
      tag,
      ind1: indicators[0] as string,
      ind2: indicators[1] as string,
      subfields: rest.map((part) => {
        const code = String.fromCodePoint(part.codePointAt(0) as number);
        return { code, value: part.slice(code.length) };
      }),
    };
  });
  if (!declaredUtf8 && parts.some((part) => part.some((byte) => byte > 0x7f))) {
    warnings.push('Đầu biểu ghi bảng mã MARC-8 nhưng nội dung là UTF-8, đã đọc theo UTF-8');
  }
  return { leader, fields };
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function decode(bytes: Buffer, tag: string, declaredUtf8: boolean): string {
  try {
    if (declaredUtf8 || !bytes.includes(0x1b)) return utf8.decode(bytes);
  } catch {
    // báo lỗi bên dưới
  }
  throw new MarcError(
    declaredUtf8
      ? `Trường ${tag}: nội dung không phải UTF-8`
      : 'Biểu ghi dùng bảng mã MARC-8 hoặc bảng mã cũ. Hãy chuyển tệp sang UTF-8 (ví dụ bằng MarcEdit) rồi nhập lại',
  );
}

/** Ném MarcError nếu biểu ghi vượt giới hạn 9.999 byte mỗi trường, 99.999 byte mỗi biểu ghi của chuẩn. */
export function toIso2709({ leader, fields }: MarcRecord): Buffer {
  let directory = '';
  const parts: Buffer[] = [];
  let at = 0;
  for (const field of fields) {
    const text = isData(field)
      ? field.ind1 + field.ind2 + field.subfields.map(({ code, value }) => SUBFIELD + code + value).join('')
      : field.value;
    const part = Buffer.from(`${text}\u001e`, 'utf8');
    if (part.length > 9_999) throw new MarcError(`Trường ${field.tag} dài quá giới hạn của ISO 2709. Hãy xuất MARCXML`);
    directory += field.tag + pad(part.length, 4) + pad(at, 5);
    parts.push(part);
    at += part.length;
  }
  const base = 24 + directory.length + 1;
  const length = base + at + 1;
  if (length > 99_999) throw new MarcError('Biểu ghi dài quá giới hạn của ISO 2709. Hãy xuất MARCXML');
  const head = `${pad(length, 5)}${leader.slice(5, 9)}a22${pad(base, 5)}${leader.slice(17, 20)}4500`;
  return Buffer.concat([Buffer.from(`${head}${directory}\u001e`, 'latin1'), ...parts, Buffer.from([RECORD_END])]);
}

const pad = (value: number, size: number) => String(value).padStart(size, '0');
