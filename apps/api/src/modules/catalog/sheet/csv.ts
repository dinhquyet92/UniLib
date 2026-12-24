import { SheetError } from './zip.js';

/** CSV theo RFC 4180, UTF-8, có hay không BOM. Dấu phân cách đoán từ dòng đầu: , ; hoặc tab. */
export function readCsv(data: Buffer, maxRows: number): string[][] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new SheetError('Tệp CSV không phải bảng mã UTF-8. Trong Excel hãy chọn "Lưu dạng CSV UTF-8".');
  }
  if (text.startsWith('\ufeff')) text = text.slice(1);
  const delimiter = guessDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  const endField = () => {
    row.push(wasQuoted ? field : field.trim());
    field = '';
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    if (rows.length > maxRows + 1) throw new SheetError(`Bảng tính có hơn ${maxRows.toLocaleString('vi')} dòng dữ liệu. Hãy tách nhỏ rồi nhập từng phần.`);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.trim() === '') {
      quoted = true;
      wasQuoted = true;
      field = '';
    } else if (ch === delimiter) endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else field += ch;
  }
  if (quoted) throw new SheetError('Tệp CSV có ngoặc kép chưa đóng');
  if (field !== '' || row.length) endRow();
  return rows;
}

function guessDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const outside = firstLine.replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t'].map((d) => [d, outside.split(d).length - 1] as const);
  return counts.reduce((best, next) => (next[1] > best[1] ? next : best))[1] > 0
    ? counts.reduce((best, next) => (next[1] > best[1] ? next : best))[0]
    : ',';
}

/** Ghi CSV UTF-8 có BOM để Excel mở đúng chữ có dấu. */
export function writeCsv(rows: readonly (readonly string[])[]): Buffer {
  const quote = (value: string) => (/[",;\r\n\t]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return Buffer.from(`\ufeff${rows.map((row) => row.map(quote).join(',')).join('\r\n')}\r\n`, 'utf8');
}
