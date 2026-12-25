/** Đọc tệp sao kê CSV của ngân hàng (docs/dac-ta/payment.md, mục 3). Chỉ lấy dòng tiền vào. */
import type { IncomingPayment } from './public/gateway.js';

export interface Format {
  readonly ref: string;
  readonly date: string;
  readonly amount: string;
  readonly content: string;
}
/** Giả định, thu ngân sửa theo mẫu sao kê thật của ngân hàng. */
export const DEFAULT_FORMAT: Format = { ref: 'Số bút toán', date: 'Ngày giao dịch', amount: 'Ghi có', content: 'Nội dung' };

export interface Line extends IncomingPayment {
  /** Số dòng trong tệp, đếm từ 1. */
  readonly line: number;
}
export interface Statement {
  readonly lines: readonly Line[];
  readonly errors: readonly { readonly line: number; readonly message: string }[];
  /** Dòng ghi nợ hay không có số tiền vào. */
  readonly skipped: number;
}

const MAX_LINES = 5000;
const HEADER_WITHIN = 30;
const MAX_AMOUNT = 999_999_999_999; // numeric(12,0)

export class StatementError extends Error {}

export function readStatement(file: Buffer, format: Format): Statement {
  const text = decode(file);
  const wanted = [format.ref, format.date, format.amount, format.content].map(plain);
  // Ngân hàng nào tách cột bằng gì thì không biết trước: thử từng dấu, lấy dấu làm hiện đủ bốn cột tiêu đề.
  for (const delimiter of [',', ';', '\t']) {
    const rows = parseCsv(text, delimiter);
    const header = rows.slice(0, HEADER_WITHIN).findIndex((row) => wanted.every((name) => row.map(plain).includes(name)));
    if (header >= 0) return readRows(rows, header, wanted.map((name) => rows[header]!.map(plain).indexOf(name)));
  }
  throw new StatementError(`Không tìm thấy dòng tiêu đề có đủ các cột: ${[format.ref, format.date, format.amount, format.content].join(', ')}`);
}

function readRows(rows: string[][], header: number, [ref, date, amount, content]: number[]): Statement {
  if (rows.length - header - 1 > MAX_LINES) throw new StatementError(`Tệp có hơn ${MAX_LINES} dòng. Hãy xuất sao kê theo khoảng ngắn hơn.`);
  const lines: Line[] = [];
  const errors: { line: number; message: string }[] = [];
  let skipped = 0;
  for (let i = header + 1; i < rows.length; i++) {
    const cell = (at: number) => (rows[i]![at] ?? '').trim();
    if (rows[i]!.every((value) => !value.trim())) continue;
    const money = parseAmount(cell(amount!));
    if (money === 0) { skipped++; continue; }
    const bankRef = cell(ref!);
    const occurredOn = parseDate(cell(date!));
    // Dòng tổng cộng cuối sao kê: có số tiền nhưng không có số bút toán lẫn ngày.
    if (!bankRef && !occurredOn) { skipped++; continue; }
    const problem = money === null ? `Số tiền "${cell(amount!)}" không phải số nguyên đồng`
      : !bankRef ? 'Thiếu số bút toán'
      : bankRef.length > 100 ? 'Số bút toán dài quá 100 ký tự'
      : !occurredOn ? `Ngày "${cell(date!)}" không đúng dạng dd/MM/yyyy`
      : null;
    if (problem) errors.push({ line: i + 1, message: problem });
    else lines.push({ line: i + 1, bankRef, amount: money!, occurredOn: occurredOn!, content: cell(content!).slice(0, 500) });
  }
  return { lines, errors, skipped };
}

const plain = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

function decode(file: Buffer): string {
  const utf16 = file[0] === 0xff && file[1] === 0xfe;
  try {
    return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8', { fatal: true }).decode(file).replaceAll('\0', '');
  } catch {
    throw new StatementError('Không đọc được tệp. Hãy lưu sao kê dạng "CSV UTF-8" (tệp Excel .xlsx chưa đọc được).');
  }
}

/** CSV theo RFC 4180: ô trong ngoặc kép được chứa dấu phân cách, xuống dòng và "" là một dấu ngoặc kép. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length) rows.push([...row, cell]);
  return rows;
}

/** 0: không có tiền vào (trống, 0, ghi nợ âm). null: không đọc được thành số nguyên đồng. */
export function parseAmount(value: string): number | null {
  const text = value.replace(/\s|vnd|vnđ|đ|\+/gi, '');
  if (text === '' || text === '-' || /^-[\d.,]+$/.test(text)) return 0;
  // Phần lẻ chỉ nhận .00 hay ,00; dấu phân cách hàng nghìn phải đúng từng nhóm ba chữ số.
  const match = /^(\d{1,3}(?:\.\d{3})+(?:,00)?|\d{1,3}(?:,\d{3})+(?:\.00)?|\d+(?:[.,]00)?)$/.exec(text);
  if (!match) return null;
  const number = Number(text.replace(/[.,]00$/, '').replace(/[.,]/g, ''));
  return number <= MAX_AMOUNT ? number : null;
}

/** dd/MM/yyyy (hoặc dùng "-") hay yyyy-MM-dd, có thể kèm giờ. Trả yyyy-MM-dd. */
export function parseDate(value: string): string | null {
  const vn = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T].*)?$/.exec(value);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(value);
  if (!vn && !iso) return null;
  const [year, month, day] = vn ? [vn[3]!, vn[2]!, vn[1]!] : [iso![1]!, iso![2]!, iso![3]!];
  const text = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}
