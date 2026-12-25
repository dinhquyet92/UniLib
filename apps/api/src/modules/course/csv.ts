/** Chữ thường, bỏ dấu, đ thành d. */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd');

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 20_000;

export class CsvError extends Error {}

export interface CsvRow {
  /** Số dòng trong tệp, tính cả dòng tiêu đề là dòng 1. */
  readonly line: number;
  readonly cells: Readonly<Record<string, string>>;
}

export interface CsvTable {
  readonly columns: readonly string[];
  readonly unknown: readonly string[];
  readonly rows: readonly CsvRow[];
}

/** "Mã học phần", "MA_HOC_PHAN" và "ma hoc phan" là cùng một cột. */
export const columnKey = (name: string) => fold(name.normalize('NFC')).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Đọc tệp CSV do phòng đào tạo xuất (thường từ Excel). Nhận UTF-8 có hoặc không có BOM, phân cách bằng
 * dấu phẩy, chấm phẩy hoặc tab, ô trong ngoặc kép theo RFC 4180. Bảng mã khác bị từ chối cả tệp.
 */
export function readCsv(
  data: Buffer, known: readonly string[], required: readonly string[], { maxBytes = MAX_BYTES, maxRows = MAX_ROWS } = {},
): CsvTable {
  if (data.length === 0) throw new CsvError('Tệp trống');
  if (data.length > maxBytes) throw new CsvError(`Tệp quá lớn. Mỗi tệp tối đa ${maxBytes / 1024 / 1024} MB; hãy tách nhỏ rồi nhập từng phần.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new CsvError('Tệp không ở bảng mã UTF-8. Trong Excel, chọn Lưu thành “CSV UTF-8 (Comma delimited)” rồi nhập lại.');
  }
  if (text.includes('\u0000')) throw new CsvError('Tệp có ký tự lạ, có thể không phải tệp CSV');
  text = text.replace(/^\ufeff/, '');

  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delimiter = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const records = split(text, delimiter);
  const header = records.shift();
  if (!header || header.cells.every((cell) => !cell.trim())) throw new CsvError('Tệp không có dòng tiêu đề');

  const keys = header.cells.map(columnKey);
  const missing = required.filter((name) => !keys.includes(name));
  if (missing.length) throw new CsvError(`Thiếu cột: ${missing.join(', ')}. Dòng đầu của tệp phải là tên các cột.`);
  const seen = new Set<string>();
  for (const key of keys) {
    if (key && seen.has(key)) throw new CsvError(`Cột “${key}” xuất hiện hai lần`);
    seen.add(key);
  }

  const rows: CsvRow[] = [];
  for (const { line, cells } of records) {
    if (cells.every((cell) => !cell.trim())) continue; // dòng trống ở cuối tệp Excel
    if (rows.length >= maxRows) throw new CsvError(`Mỗi tệp tối đa ${maxRows.toLocaleString('vi')} dòng. Hãy tách nhỏ tệp.`);
    const row: Record<string, string> = {};
    keys.forEach((key, i) => {
      if (known.includes(key)) row[key] = (cells[i] ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
    });
    rows.push({ line, cells: row });
  }
  return { columns: keys, unknown: keys.filter((key) => key && !known.includes(key)), rows };
}

function split(text: string, delimiter: string): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else {
        if (char === '\n') line++;
        cell += char;
      }
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      cells.push(cell);
      out.push({ line: start, cells });
      cells = [];
      cell = '';
      line++;
      start = line;
    } else cell += char;
  }
  if (quoted) throw new CsvError(`Dòng ${start}: thiếu dấu ngoặc kép đóng`);
  if (cell !== '' || cells.length) {
    cells.push(cell);
    out.push({ line: start, cells });
  }
  return out;
}

/** YYYY-MM-DD hoặc DD/MM/YYYY. null: sai dạng hoặc ngày không có thật. */
export function parseDate(raw: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  const vn = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : vn ? [vn[3], vn[2], vn[1]] : [];
  if (!y) return null;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return date.toISOString().slice(0, 10);
}

/** Ô ghi một tệp CSV, kể cả công thức Excel bị vô hiệu hoá: ô bắt đầu bằng = + - @ được thêm dấu nháy. */
export function csvCell(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",;\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
