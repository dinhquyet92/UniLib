import { SaxesParser, type SaxesTagNS } from 'saxes';
import { readZip, SheetError, unzipEntry, writeZip, type ZipEntry } from './zip.js';

const PART_LIMIT = 50 * 1024 * 1024;
const MAX_COLUMNS = 100;

/**
 * Đọc trang tính đầu của tệp .xlsx thành bảng chữ. Không chạy công thức: ô công thức lấy giá trị đã lưu sẵn.
 * Không nhận DOCTYPE, như khi đọc MARCXML.
 */
export function readXlsx(data: Buffer, maxRows: number): string[][] {
  const entries = new Map(readZip(data).map((entry) => [entry.name, entry]));
  const part = (name: string): string | null => {
    const entry = entries.get(name);
    if (!entry) return null;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(unzipEntry(data, entry, PART_LIMIT));
    } catch (error) {
      if (error instanceof SheetError) throw error;
      throw new SheetError('Tệp .xlsx có phần không phải UTF-8');
    }
  };
  const workbook = part('xl/workbook.xml');
  if (!workbook) throw new SheetError('Không thấy trang tính nào. Tệp có đúng là .xlsx không?');
  const sheetPath = firstSheetPath(workbook, part('xl/_rels/workbook.xml.rels') ?? '');
  const sheet = sheetPath && part(sheetPath);
  if (!sheet) throw new SheetError('Không đọc được trang tính đầu tiên');
  return readSheet(sheet, sharedStrings(part('xl/sharedStrings.xml')), maxRows);
}

function parse(xml: string, handlers: {
  open?: (node: SaxesTagNS) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
}): void {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', () => {
    throw new SheetError('Tệp .xlsx bị hỏng');
  });
  parser.on('doctype', () => {
    throw new SheetError('Tệp .xlsx có khai báo DOCTYPE, không được nhận');
  });
  if (handlers.open) parser.on('opentag', handlers.open);
  if (handlers.close) parser.on('closetag', (node) => handlers.close!(node.local));
  if (handlers.text) {
    parser.on('text', handlers.text);
    parser.on('cdata', handlers.text);
  }
  parser.write(xml).close();
}

function firstSheetPath(workbook: string, rels: string): string | null {
  let relId: string | null = null;
  parse(workbook, {
    open: (node) => {
      if (node.local === 'sheet' && relId === null) {
        relId = Object.values(node.attributes).find((a) => a.local === 'id' && a.prefix !== '')?.value ?? null;
      }
    },
  });
  let target: string | null = null;
  parse(rels, {
    open: (node) => {
      if (node.local === 'Relationship' && node.attributes.Id?.value === relId) target = node.attributes.Target?.value ?? null;
    },
  });
  if (!target) return 'xl/worksheets/sheet1.xml';
  const path = (target as string).startsWith('/') ? (target as string).slice(1) : `xl/${target as string}`;
  // Chỉ đi trong thư mục xl/, không theo đường dẫn lạ.
  return /^xl\/[\w/.-]+\.xml$/.test(path) && !path.includes('..') ? path : null;
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  let current: string | null = null;
  let inText = false;
  let phonetic = 0;
  parse(xml, {
    open: (node) => {
      if (node.local === 'si') current = '';
      else if (node.local === 'rPh') phonetic++;
      else if (node.local === 't' && phonetic === 0) inText = true;
    },
    close: (name) => {
      if (name === 'si') {
        strings.push(current ?? '');
        current = null;
      } else if (name === 'rPh') phonetic--;
      else if (name === 't') inText = false;
    },
    text: (text) => {
      if (inText && current !== null) current += text;
    },
  });
  return strings;
}

function columnOf(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference)?.[1] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function readSheet(xml: string, strings: readonly string[], maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] | null = null;
  let rowNumber = 0;
  let cell: { column: number; type: string; value: string; inValue: boolean } | null = null;
  let nextColumn = 0;
  parse(xml, {
    open: (node) => {
      if (node.local === 'row') {
        const r = Number(node.attributes.r?.value ?? rowNumber + 1);
        rowNumber = Number.isInteger(r) && r > rowNumber ? r : rowNumber + 1;
        if (rowNumber > maxRows + 1) throw new SheetError(`Bảng tính có hơn ${maxRows.toLocaleString('vi')} dòng dữ liệu. Hãy tách nhỏ rồi nhập từng phần.`);
        while (rows.length < rowNumber - 1) rows.push([]);
        row = [];
        nextColumn = 0;
      } else if (node.local === 'c' && row) {
        const reference = node.attributes.r?.value;
        const column = reference ? columnOf(reference) : nextColumn;
        nextColumn = column + 1;
        cell = { column, type: node.attributes.t?.value ?? 'n', value: '', inValue: false };
      } else if ((node.local === 'v' || node.local === 't') && cell) cell.inValue = true;
    },
    close: (name) => {
      if ((name === 'v' || name === 't') && cell) cell.inValue = false;
      else if (name === 'c' && cell && row) {
        if (cell.column < MAX_COLUMNS) row[cell.column] = valueOf(cell.type, cell.value, strings);
        cell = null;
      } else if (name === 'row' && row) {
        rows.push(Array.from(row, (value) => value ?? ''));
        row = null;
      }
    },
    text: (text) => {
      if (cell?.inValue) cell.value += text;
    },
  });
  return rows;
}

function valueOf(type: string, raw: string, strings: readonly string[]): string {
  if (type === 's') return strings[Number(raw)] ?? '';
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  if (type === 'n') {
    // Năm, ISBN gõ như số: 2024 chứ không phải 2024.0.
    const integer = /^(-?\d+)(\.0+)?$/.exec(raw.trim());
    return integer ? integer[1]! : raw.trim();
  }
  return raw; // inlineStr, str (kết quả công thức), e (lỗi)
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // Ký tự điều khiển không hợp lệ trong XML 1.0.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const columnName = (n: number): string => (n < 26 ? String.fromCharCode(65 + n) : columnName(Math.floor(n / 26) - 1) + String.fromCharCode(65 + (n % 26)));

/** Một trang tính, chữ để nguyên (inlineStr), dòng đầu in đậm. Đủ cho tệp mẫu. */
export function writeXlsx(rows: readonly (readonly string[])[], sheetName = 'Tai lieu'): Buffer {
  const cells = rows.map((row, r) =>
    `<row r="${r + 1}">${row.map((value, c) =>
      `<c r="${columnName(c)}${r + 1}" t="inlineStr"${r === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`).join('')}</row>`,
  ).join('');
  const xml = (body: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`, 'utf8');
  return writeZip([
    { name: '[Content_Types].xml', data: xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
    { name: '_rels/.rels', data: xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { name: 'xl/workbook.xml', data: xml(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
    { name: 'xl/styles.xml', data: xml('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>') },
    { name: 'xl/worksheets/sheet1.xml', data: xml(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`) },
  ]);
}

export type { ZipEntry };
