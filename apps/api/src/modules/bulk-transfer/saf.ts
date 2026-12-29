import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { KINDS, parseForm, type PackageRecord, type RecordForm } from '../catalog/public/saf.js';

/**
 * Gói "UniLib SAF": mỗi mục là một thư mục theo Simple Archive Format của DSpace (bố cục là hiểu biết chung, chưa đối chiếu
 * được với tài liệu DSpace vì trang bị chặn robots), kèm `metadata_unilib.json` giữ đủ mọi trường biên mục.
 */
export const FORMAT = 'unilib-saf/1';
/** Một tệp XML hay JSON của một mục không lớn hơn mức này. */
export const MAX_TEXT_BYTES = 1_000_000;
export const MAX_ITEM_FILES = 50;
const MAX_VALUES = 1000;

/** Lỗi của một mục trong gói, nói được với thủ thư. */
export class PackageError extends Error {}

const BAD_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const escape = (text: string) =>
  text.replace(BAD_XML_CHARS, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type Value = readonly [element: string, qualifier: string, text: string, language?: string];

const CONTRIBUTOR: Record<string, string> = { author: 'author', advisor: 'advisor', editor: 'editor', translator: 'other', contributor: 'other' };

/** Các dòng <dcvalue> của một biểu ghi, dùng chung cho dublin_core.xml và xuất XML chỉ metadata. */
export function dublinCoreLines(form: RecordForm): string[] {
  const values: Value[] = [['title', 'none', form.title]];
  if (form.subtitle) values.push(['title', 'alternative', form.subtitle]);
  for (const { name, role } of form.contributors) values.push(['contributor', CONTRIBUTOR[role] ?? 'other', name]);
  if (form.publishedYear !== null) values.push(['date', 'issued', String(form.publishedYear)]);
  values.push(['language', 'iso', form.language]);
  if (form.publisher) values.push(['publisher', 'none', form.publisher]);
  for (const subject of form.subjects) values.push(['subject', 'none', subject]);
  for (const scheme of ['isbn', 'issn', 'doi'] as const) for (const value of form[scheme]) values.push(['identifier', scheme, value]);
  if (form.abstract.vi) values.push(['description', 'abstract', form.abstract.vi, 'vi']);
  if (form.abstract.en) values.push(['description', 'abstract', form.abstract.en, 'en']);
  values.push(['type', 'none', form.kind]);
  return values.map(([element, qualifier, text, language]) =>
    `  <dcvalue element="${element}" qualifier="${qualifier}"${language ? ` language="${language}"` : ''}>${escape(text)}</dcvalue>`);
}

/** dublin_core.xml: phần tương thích DSpace, khoảng mười hai trường. Không mất mát thì đã có metadata_unilib.json. */
export function buildDublinCore(form: RecordForm): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<dublin_core>\n${dublinCoreLines(form).join('\n')}\n</dublin_core>\n`;
}

export const xmlEscape = escape;

/**
 * Đọc dublin_core.xml. Không nhận DOCTYPE, nên không có thực thể ngoài (XXE) hay thực thể nở ra (billion laughs); saxes cũng
 * không bao giờ mở tệp hay địa chỉ nào. Giới hạn kích thước và số giá trị.
 */
export function parseDublinCore(xml: string): { form: unknown; warnings: string[] } {
  if (Buffer.byteLength(xml) > MAX_TEXT_BYTES) throw new PackageError('dublin_core.xml lớn quá 1 MB');
  const values: { element: string; qualifier: string; language: string; text: string }[] = [];
  let current: (typeof values)[number] | null = null;
  let root = false;
  const parser = new SaxesParser();
  parser.on('error', (error) => {
    throw new PackageError(`dublin_core.xml hỏng: ${error.message.split('\n')[0]}`);
  });
  parser.on('doctype', () => {
    throw new PackageError('dublin_core.xml có khai báo DOCTYPE, không được nhận');
  });
  parser.on('opentag', (node) => {
    if (!root) {
      if (node.name !== 'dublin_core') throw new PackageError('Phần tử gốc của dublin_core.xml phải là dublin_core');
      root = true;
    } else if (node.name === 'dcvalue' && !current) {
      if (values.length >= MAX_VALUES) throw new PackageError(`dublin_core.xml có quá ${MAX_VALUES} giá trị`);
      const attribute = (name: string) => String(node.attributes[name] ?? '');
      current = { element: attribute('element'), qualifier: attribute('qualifier') || 'none', language: attribute('language'), text: '' };
    } else {
      throw new PackageError(`Phần tử <${node.name}> không có trong dublin_core.xml`);
    }
  });
  parser.on('text', (text) => {
    if (current) current.text += text;
  });
  parser.on('closetag', (node) => {
    if (node.name === 'dcvalue' && current) {
      values.push(current);
      current = null;
    }
  });
  parser.write(xml.replace(/^\ufeff/, '')).close();
  if (!root) throw new PackageError('dublin_core.xml rỗng');

  const warnings: string[] = [];
  const of = (element: string, qualifier: string) => values.filter((v) => v.element === element && v.qualifier === qualifier);
  const first = (element: string, qualifier: string) => of(element, qualifier)[0]?.text.trim() ?? null;
  const role = (qualifier: string, name: 'author' | 'advisor' | 'editor' | 'contributor') =>
    of('contributor', qualifier).map(({ text }) => ({ name: text, role: name }));
  const year = first('date', 'issued')?.match(/^\d{4}/)?.[0];
  const kind = first('type', 'none');
  if (kind && !(KINDS as readonly string[]).includes(kind)) warnings.push(`Loại “${kind}” chưa biết, nhập thành “khác”`);
  const language = first('language', 'iso')?.toLowerCase();
  if (!language) warnings.push('Không có ngôn ngữ, mặc định tiếng Việt');
  const abstractOf = (lang: string) => of('description', 'abstract').find((v) => v.language === lang)?.text ?? null;
  return {
    warnings,
    form: {
      kind: kind && (KINDS as readonly string[]).includes(kind) ? kind : 'other',
      title: first('title', 'none') ?? '',
      subtitle: first('title', 'alternative'),
      language: language ?? 'vi',
      publisher: first('publisher', 'none'),
      publishedYear: year ? Number(year) : null,
      abstract: { vi: abstractOf('vi') ?? of('description', 'abstract').find((v) => !v.language)?.text ?? null, en: abstractOf('en') },
      contributors: [...role('author', 'author'), ...role('advisor', 'advisor'), ...role('editor', 'editor'), ...role('other', 'contributor')],
      subjects: of('subject', 'none').map(({ text }) => text),
      isbn: of('identifier', 'isbn').map(({ text }) => text),
      issn: of('identifier', 'issn').map(({ text }) => text),
      doi: of('identifier', 'doi').map(({ text }) => text),
    },
  };
}

export interface ContentLine { readonly name: string; readonly bundle: string; readonly label: string | null }

/** Tên tệp trong một mục: một đoạn đường dẫn, không thoát khỏi thư mục của mục. */
export const SAFE_NAME = /^[^\\/\u0000-\u001F\u007F]{1,200}$/u;
export const isSafeName = (name: string) => SAFE_NAME.test(name) && name !== '.' && name !== '..' && !name.startsWith('.');

export function buildContents(lines: readonly ContentLine[]): string {
  return lines.map(({ name, bundle, label }) => `${name}\tbundle:${bundle}${label ? `\tdescription:${label.replace(/[\t\r\n]+/g, ' ')}` : ''}`).join('\n') + (lines.length ? '\n' : '');
}

export function parseContents(text: string): ContentLine[] {
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new PackageError('Tệp contents lớn quá 1 MB');
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length > MAX_ITEM_FILES) throw new PackageError(`Một mục tối đa ${MAX_ITEM_FILES} tệp`);
  const seen = new Set<string>();
  return lines.map((line) => {
    const [name = '', ...rest] = line.split('\t');
    if (!isSafeName(name)) throw new PackageError(`Tên tệp “${name.slice(0, 60)}” trong contents không hợp lệ`);
    if (seen.has(name)) throw new PackageError(`Tệp ${name} khai hai lần trong contents`);
    seen.add(name);
    const bundle = rest.find((part) => part.startsWith('bundle:'))?.slice(7).trim() || 'ORIGINAL';
    const label = rest.find((part) => part.startsWith('description:'))?.slice(12).trim() || null;
    return { name, bundle: bundle.toUpperCase(), label };
  });
}

export interface UnilibJson {
  readonly format: typeof FORMAT;
  readonly record: RecordForm;
  readonly orgUnit: string | null;
  readonly collections: readonly string[];
  /** Handle ở hệ thống cũ, chỉ để tra cứu: nhập không dùng lại (cấp mới theo trường). */
  readonly handle: string | null;
  readonly sourceId: string;
}

export const buildUnilibJson = (record: PackageRecord): string =>
  JSON.stringify({ format: FORMAT, record: record.form, orgUnit: record.orgUnit, collections: record.collections, handle: record.handle, sourceId: record.id } satisfies UnilibJson, null, 2) + '\n';

export function parseUnilibJson(text: string): { form: unknown; orgUnit: string | null; collections: string[]; handle: string | null } {
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new PackageError('metadata_unilib.json lớn quá 1 MB');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PackageError('metadata_unilib.json không phải JSON');
  }
  const object = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (object.format !== FORMAT) throw new PackageError(`metadata_unilib.json không đúng định dạng ${FORMAT}`);
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  return {
    form: object.record,
    orgUnit: typeof object.orgUnit === 'string' ? object.orgUnit : null,
    collections: strings(object.collections).slice(0, 50),
    handle: typeof object.handle === 'string' ? object.handle : null,
  };
}

export interface ParsedItem {
  readonly form: RecordForm | null;
  readonly orgUnit: string | null;
  readonly collections: readonly string[];
  readonly handle: string | null;
  readonly files: readonly ContentLine[];
  /** Tệp bị bỏ qua (không phải bundle ORIGINAL). */
  readonly skipped: readonly string[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** SHA-256(dublin_core.xml + contents): nhập lại cùng mục thì nhận ra. */
  readonly key: Buffer;
}

export interface RawItem {
  readonly dublinCore: unknown;
  readonly contents: unknown;
  readonly unilib?: unknown;
}

/** Khoá idempotency của mục: hai tệp nối với nhau, ngăn bằng một byte NUL. */
export const itemKey = (dublinCore: string, contents: string): Buffer =>
  createHash('sha256').update(dublinCore, 'utf8').update('\u0000').update(contents, 'utf8').digest();

/** Kiểm một mục. Lỗi nào cũng thành lời báo cho mục đó, không ném: một mục hỏng không làm hỏng cả gói. */
export function parseItem(raw: RawItem): ParsedItem {
  const errors: string[] = [];
  const warnings: string[] = [];
  const text = (value: unknown, name: string, required: boolean): string | null => {
    if (typeof value === 'string') return value;
    if (required) errors.push(`Thiếu ${name}`);
    return null;
  };
  const dublinCore = text(raw.dublinCore, 'dublin_core.xml', true);
  const contents = text(raw.contents, 'contents', false) ?? '';
  const unilib = typeof raw.unilib === 'string' ? raw.unilib : null;
  let form: unknown = null;
  let orgUnit: string | null = null;
  let collections: string[] = [];
  let handle: string | null = null;
  let files: ContentLine[] = [];
  try {
    if (dublinCore !== null) {
      const dc = parseDublinCore(dublinCore);
      form = dc.form;
      warnings.push(...dc.warnings);
    }
    if (unilib !== null) {
      // Bản đầy đủ thắng bản DC: DC chỉ có khoảng mười hai trường và gộp vai trò dịch giả, cộng tác viên.
      const full = parseUnilibJson(unilib);
      form = full.form;
      ({ orgUnit, collections, handle } = full);
      warnings.length = 0;
    }
    files = parseContents(contents);
  } catch (error) {
    if (!(error instanceof PackageError)) throw error;
    errors.push(error.message);
  }
  let parsed: RecordForm | null = null;
  if (form !== null && !errors.length) {
    const result = parseForm(form);
    if ('errors' in result) errors.push(...Object.entries(result.errors).map(([field, message]) => `${field}: ${message}`));
    else parsed = result.form;
  }
  const originals = files.filter(({ bundle }) => bundle === 'ORIGINAL');
  const skipped = files.filter(({ bundle }) => bundle !== 'ORIGINAL').map(({ name }) => name);
  if (skipped.length) warnings.push(`Bỏ qua ${skipped.length} tệp không thuộc bundle ORIGINAL (bản đọc được dựng lại khi nhập)`);
  return {
    form: errors.length ? null : parsed, orgUnit, collections, handle, files: originals, skipped, errors, warnings,
    key: itemKey(dublinCore ?? '', contents),
  };
}

/** checksums.sha256: mỗi dòng `<hex>  <tên tệp>`, như sha256sum. */
export function parseChecksums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line);
    if (match) map.set(match[2]!, match[1]!.toLowerCase());
  }
  return map;
}
export const checksumLines = (entries: readonly { name: string; sha256: string }[]): string =>
  entries.map(({ name, sha256 }) => `${sha256}  ${name}`).join('\n') + (entries.length ? '\n' : '');
