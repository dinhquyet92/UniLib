import { SaxesParser } from 'saxes';
import type { ParsedRecord } from './iso2709.js';
import { checkRecord, isData, type MarcField, MarcError, type MarcRecord, type Subfield } from './record.js';

const MARC_NS = 'http://www.loc.gov/MARC21/slim';

export interface ParsedXml {
  readonly records: ParsedRecord[];
  /** Lời báo lỗi trong câu trả lời SRU. */
  readonly diagnostics: string[];
}

/**
 * Đọc MARCXML, đứng riêng hoặc nằm trong câu trả lời SRU. Không nhận DOCTYPE: đó là đường của
 * các kiểu tấn công nở thực thể và đọc tệp trên máy chủ. XML hỏng thì ném MarcError cho cả tệp.
 */
export function parseMarcXml(data: Uint8Array | string, limit: number): ParsedXml {
  let xml: string;
  try {
    xml = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new MarcError('Tệp XML không phải bảng mã UTF-8');
  }
  const records: ParsedRecord[] = [];
  const diagnostics: string[] = [];
  let text: string | null = null; // khác null: đang đọc chữ của một phần tử
  let leader = '';
  let fields: MarcField[] = [];
  let inside = false;
  let data_: { tag: string; ind1: string; ind2: string; subfields: Subfield[] } | null = null;
  let attributes: Record<string, string> = {};

  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', (error) => {
    throw new MarcError(`Tệp XML hỏng: ${error.message}`);
  });
  parser.on('doctype', () => {
    throw new MarcError('Tệp XML có khai báo DOCTYPE, không được nhận');
  });
  parser.on('opentag', (node) => {
    if (node.uri !== MARC_NS && node.uri !== '') {
      if (node.local === 'message' || node.local === 'details') text = '';
      return;
    }
    attributes = Object.fromEntries(Object.values(node.attributes).map(({ local, value }) => [local, value]));
    if (node.local === 'record') {
      inside = true;
      leader = '';
      fields = [];
    } else if (inside && node.local === 'datafield') {
      const { tag = '', ind1 = ' ', ind2 = ' ' } = attributes;
      data_ = { tag, ind1: ind1 || ' ', ind2: ind2 || ' ', subfields: [] };
    } else if (inside && ['leader', 'controlfield', 'subfield'].includes(node.local)) {
      text = '';
    }
  });
  const onText = (part: string) => {
    if (text !== null) text += part;
  };
  parser.on('text', onText);
  parser.on('cdata', onText);
  parser.on('closetag', ({ local, uri }) => {
    const value = text ?? '';
    if (uri !== MARC_NS && uri !== '') {
      if ((local === 'message' || local === 'details') && value.trim()) diagnostics.push(value.trim().slice(0, 300));
      text = null;
      return;
    }
    if (!inside) return;
    if (local === 'leader') leader = value;
    else if (local === 'controlfield') fields.push({ tag: attributes.tag ?? '', value });
    else if (local === 'subfield') data_?.subfields.push({ code: attributes.code ?? '', value });
    else if (local === 'datafield' && data_) {
      fields.push(data_);
      data_ = null;
    } else if (local === 'record') {
      inside = false;
      if (records.length < limit) {
        const record = { leader, fields };
        records.push({ record, errors: checkRecord(record), warnings: [] });
      }
    }
    text = null;
  });
  parser.write(xml).close();
  return { records, diagnostics };
}

const encode = (text: string) =>
  text.replace(/[&<>"\r\n\t]/g, (char) => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : `&#${char.charCodeAt(0)};`));

export function toMarcXml(records: readonly MarcRecord[]): string {
  const body = records.map(
    ({ leader, fields }) =>
      `  <record>\n    <leader>${encode(leader)}</leader>\n${fields
        .map((field) =>
          isData(field)
            ? `    <datafield tag="${encode(field.tag)}" ind1="${encode(field.ind1)}" ind2="${encode(field.ind2)}">\n${field.subfields
                .map(({ code, value }) => `      <subfield code="${encode(code)}">${encode(value)}</subfield>\n`)
                .join('')}    </datafield>\n`
            : `    <controlfield tag="${encode(field.tag)}">${encode(field.value)}</controlfield>\n`,
        )
        .join('')}  </record>\n`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<collection xmlns="${MARC_NS}">\n${body.join('')}</collection>\n`;
}
