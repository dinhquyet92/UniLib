/** Biểu ghi MARC 21, đúng hình dạng lưu trong catalog.instance.marc. Thứ tự trường và trường con được giữ nguyên. */
export interface MarcRecord {
  readonly leader: string;
  readonly fields: readonly MarcField[];
}
export interface ControlField {
  readonly tag: string;
  readonly value: string;
}
export interface Subfield {
  readonly code: string;
  readonly value: string;
}
export interface DataField {
  readonly tag: string;
  readonly ind1: string;
  readonly ind2: string;
  readonly subfields: readonly Subfield[];
}
export type MarcField = ControlField | DataField;

/** Lỗi của riêng một biểu ghi; các biểu ghi khác trong tệp vẫn đọc tiếp. */
export class MarcError extends Error {}

export const isData = (field: MarcField): field is DataField => 'subfields' in field;
export const isControlTag = (tag: string) => tag.startsWith('00');

// Ký tự điều khiển không ghi được ra XML, trừ tab và xuống dòng. Dấu phân cách của ISO 2709 cũng nằm trong số này.
// Surrogate lẻ không ghi được ra UTF-8.
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/u;

/** Đủ chặt để xuất lại được ở cả hai định dạng mà không mất gì. */
export function checkRecord(record: MarcRecord): string[] {
  const errors: string[] = [];
  if (!/^[\x20-\x7e]{24}$/.test(record.leader)) errors.push('Đầu biểu (leader) phải có đúng 24 ký tự');
  for (const field of record.fields) {
    if (!/^[0-9A-Za-z]{3}$/.test(field.tag)) {
      errors.push(`Nhãn trường "${field.tag}" không hợp lệ`);
    } else if (isData(field)) {
      if (!/^[\x20-\x7e]$/.test(field.ind1) || !/^[\x20-\x7e]$/.test(field.ind2)) {
        errors.push(`Trường ${field.tag}: chỉ thị phải là một ký tự`);
      }
      if (field.subfields.some(({ code }) => !/^[\x21-\x7e]$/.test(code))) {
        errors.push(`Trường ${field.tag}: mã trường con phải là một ký tự`);
      }
      if (field.subfields.some(({ value }) => FORBIDDEN.test(value))) {
        errors.push(`Trường ${field.tag}: có ký tự điều khiển lạ`);
      }
    } else if (FORBIDDEN.test(field.value)) {
      errors.push(`Trường ${field.tag}: có ký tự điều khiển lạ`);
    }
  }
  return errors;
}

// ------------------------------------------------------------------ Dạng chữ để thủ thư sửa tay
// Cùng cách viết với MarcEdit:  =245  10$aGiải tích$bTập một
// Chỉ thị hoặc ô trống viết là "\". Ký tự trùng với dấu quy ước viết thành {dollar}, {bsol}...

const ESCAPES: Record<string, string> = {
  '{': '{lcub}', '}': '{rcub}', $: '{dollar}', '\\': '{bsol}', '\n': '{lf}', '\r': '{cr}',
};
const UNESCAPES = new Map(Object.entries(ESCAPES).map(([char, name]) => [name, char]));
const escape = (text: string) => text.replace(/[{}$\\\n\r]/g, (char) => ESCAPES[char] as string);
const unescape = (text: string, where: string) =>
  text.replace(/\{[^{}]*\}?|\}/g, (name) => {
    const char = UNESCAPES.get(name);
    if (char === undefined) throw new MarcError(`${where}: "${name}" không phải ký hiệu quy ước`);
    return char;
  });
const showBlank = (text: string) => escape(text).replaceAll(' ', '\\');
const readBlank = (text: string, where: string) => unescape(text.replaceAll('\\', ' '), where);

export function toText({ leader, fields }: MarcRecord): string {
  return [
    `=LDR  ${showBlank(leader)}`,
    ...fields.map((field) =>
      isData(field)
        ? `=${field.tag}  ${showBlank(field.ind1)}${showBlank(field.ind2)}${field.subfields.map(({ code, value }) => `$${escape(code)}${escape(value)}`).join('')}`
        : `=${field.tag}  ${showBlank(field.value)}`,
    ),
  ].join('\n');
}

/** Ném MarcError kèm số dòng. */
export function fromText(text: string): MarcRecord {
  let leader: string | null = null;
  const fields: MarcField[] = [];
  for (const [index, line] of text.replaceAll('\r\n', '\n').split('\n').entries()) {
    if (line.trim() === '') continue;
    const where = `Dòng ${index + 1}`;
    const [, tag = '', body = ''] = /^=([0-9A-Za-z]{3}) {2}(.*)$/s.exec(line) ?? [];
    if (!tag) throw new MarcError(`${where}: phải bắt đầu bằng "=", ba ký tự nhãn trường rồi hai dấu cách`);
    if (tag === 'LDR') {
      if (leader !== null) throw new MarcError(`${where}: có hai dòng LDR`);
      leader = readBlank(body, where);
    } else if (isControlTag(tag)) {
      fields.push({ tag, value: readBlank(body, where) });
    } else {
      const [, ind1 = '', ind2 = '', rest = ''] = /^(\{\w+\}|[^$])(\{\w+\}|[^$])(.*)$/s.exec(body) ?? [];
      if (!ind1) throw new MarcError(`${where}: thiếu hai chỉ thị (để trống thì viết "\\\\")`);
      if (rest && !rest.startsWith('$')) throw new MarcError(`${where}: sau hai chỉ thị phải là "$" và mã trường con`);
      const subfields = rest.split('$').slice(1).map((part) => {
        const [code = ''] = /^(\{\w+\}|.)/s.exec(part) ?? [];
        if (!code.trim()) throw new MarcError(`${where}: sau "$" phải có mã trường con. Muốn viết dấu đô la thì gõ {dollar}`);
        return { code: unescape(code, where), value: unescape(part.slice(code.length), where) };
      });
      fields.push({ tag, ind1: readBlank(ind1, where), ind2: readBlank(ind2, where), subfields });
    }
  }
  if (leader === null) throw new MarcError('Thiếu dòng =LDR ở đầu');
  const record = { leader, fields };
  const [error] = checkRecord(record);
  if (error) throw new MarcError(error);
  return record;
}
