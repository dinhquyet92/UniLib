/**
 * Trích dẫn APA 7, BibTeX và RIS từ biểu ghi đã công bố (docs/17, mục 17.3). Chỉ là hàm thuần,
 * để bài thử so được từng ký tự.
 */

export interface CitationSource {
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly contributors: readonly { readonly name: string; readonly role: string }[];
  readonly subjects: readonly string[];
  readonly identifiers: readonly { readonly scheme: string; readonly value: string }[];
  readonly abstract: Readonly<Record<string, string>> | null;
  /** Tên trường, ghi vào luận văn khi biểu ghi không có nhà xuất bản. */
  readonly school: string | null;
  /** Trang tài liệu trên cổng của trường. */
  readonly pageUrl: string;
}
export interface Segment {
  readonly text: string;
  readonly italic: boolean;
}
export interface Citation {
  readonly apa: Segment[];
  readonly bibtex: string;
  readonly ris: string;
}

const THESIS_LABEL = 'Luận văn';

export function cite(source: CitationSource): Citation {
  return { apa: apa(source), bibtex: bibtex(source), ris: ris(source) };
}

const named = (source: CitationSource, role: string) =>
  source.contributors.filter((c) => c.role === role).map(({ name }) => name.trim()).filter(Boolean);
const values = (source: CitationSource, scheme: string) =>
  source.identifiers.filter((d) => d.scheme === scheme).map(({ value }) => value);
const fullTitle = ({ title, subtitle }: CitationSource) => (subtitle ? `${stripEnd(title)}: ${subtitle}` : title);
const stripEnd = (text: string) => text.trim().replace(/[\s.:;,/]+$/u, '');

/** DOI trước, rồi handle, cuối cùng là trang trên cổng. */
export function linkOf(source: CitationSource): string {
  const [doi] = values(source, 'doi');
  if (doi) return `https://doi.org/${doi}`;
  const [handle] = values(source, 'handle');
  if (handle) return `https://hdl.handle.net/${handle}`;
  return source.pageUrl;
}

// ------------------------------------------------------------------ APA 7

/** "Nguyễn, Văn An" → "Nguyễn, V. A."; tên viết liền không dấu phẩy thì giữ nguyên, vì không biết đâu là họ. */
export function apaName(name: string): string {
  const comma = name.indexOf(',');
  if (comma < 0) return name.trim();
  const family = name.slice(0, comma).trim();
  const given = name.slice(comma + 1).trim();
  if (!given) return family;
  const initials = given
    .split(/\s+/u)
    .filter(Boolean)
    .map((part) => part.split('-').map((piece) => `${[...piece][0]?.toLocaleUpperCase('vi') ?? ''}.`).join('-'))
    .join(' ');
  return `${family}, ${initials}`;
}

/** APA 7: hai người nối ", &"; quá 20 người thì 19 người đầu, "…", rồi người cuối. */
export function apaNames(names: readonly string[]): string {
  const list = names.map(apaName);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0]!;
  if (list.length > 20) return `${list.slice(0, 19).join(', ')}, . . . ${list.at(-1)}`;
  return `${list.slice(0, -1).join(', ')}, & ${list.at(-1)}`;
}

const endWithPeriod = (text: string) => (/[.?!]$/u.test(text.trim()) ? text.trim() : `${text.trim()}.`);

function apa(source: CitationSource): Segment[] {
  const plain = (text: string): Segment => ({ text, italic: false });
  const italic = (text: string): Segment => ({ text, italic: true });
  const authors = named(source, 'author');
  const editors = named(source, 'editor');
  const who = authors.length ? apaNames(authors) : editors.length ? `${apaNames(editors)} (${editors.length > 1 ? 'Eds.' : 'Ed.'})` : '';
  const year = `(${source.publishedYear ?? 'n.d.'}).`;
  const title = stripEnd(fullTitle(source));
  const publisher = source.publisher ? stripEnd(source.publisher) : null;

  // Bài báo: nhan đề không nghiêng. Luận văn: nơi cấp bằng ghi trong ngoặc vuông, không ghi lại ở sau.
  const work: Segment[] =
    source.kind === 'article' ? [plain(`${endWithPeriod(title)} `)]
    : source.kind === 'thesis' ? [italic(title), plain(` [${[THESIS_LABEL, publisher ?? source.school].filter(Boolean).join(', ')}]. `)]
    : [italic(title), plain(/[?!]$/u.test(title) ? ' ' : '. ')];
  const after = source.kind !== 'thesis' && publisher ? [plain(`${endWithPeriod(publisher)} `)] : [];
  // Không có tác giả thì nhan đề đứng đầu, năm theo sau.
  const head = who ? [plain(`${endWithPeriod(who)} ${year} `), ...work] : [...work, plain(`${year} `)];
  return merge([...head, ...after, plain(linkOf(source))]);
}

/** Gộp các đoạn liền nhau cùng kiểu, để chép ra chữ thường không lẫn khoảng trắng thừa. */
function merge(parts: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const part of parts) {
    if (!part.text) continue;
    const last = out.at(-1);
    if (last && last.italic === part.italic) out[out.length - 1] = { text: last.text + part.text, italic: last.italic };
    else out.push(part);
  }
  return out.map((part, i) => (i === out.length - 1 ? { ...part, text: part.text.trimEnd() } : part));
}

export const apaText = (segments: readonly Segment[]) => segments.map(({ text }) => text).join('');

// ------------------------------------------------------------------ BibTeX

const BIBTEX_TYPE: Record<string, string> = { book: 'book', textbook: 'book', thesis: 'thesis', article: 'article' };

/** Thoát ký tự đặc biệt của LaTeX. Chữ có dấu giữ nguyên UTF-8: biber, Zotero, JabRef đều đọc được. */
export function bibEscape(text: string): string {
  const special: Record<string, string> = { '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
  // Một lượt duy nhất, để {} vừa thêm không bị thoát lần nữa.
  return text.replace(/[\r\n\t]+/g, ' ').replace(/[\\~^{}&%$#_]/g, (ch) => special[ch] ?? `\\${ch}`);
}

/** Tên viết liền bọc trong {} để BibTeX không tách nhầm "Bình" thành họ. */
const bibName = (name: string) => (name.includes(',') ? bibEscape(name.trim()) : `{${bibEscape(name.trim())}}`);

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

export function bibKey(source: CitationSource): string {
  const [first] = [...named(source, 'author'), ...named(source, 'editor')];
  const family = first ? (first.includes(',') ? first.split(',')[0]! : first.split(/\s+/)[0]!) : '';
  const word = fold(source.title).split(/[^a-z0-9]+/).find((w) => w.length > 2 && /[a-z]/.test(w)) ?? 'tailieu';
  const key = `${fold(family).replace(/[^a-z0-9]/g, '')}${source.publishedYear ?? ''}${word}`;
  return key || 'tailieu';
}

function bibtex(source: CitationSource): string {
  const type = BIBTEX_TYPE[source.kind] ?? 'misc';
  const fields: [string, string][] = [];
  const add = (name: string, value: string | null | undefined, raw = false) => {
    if (value) fields.push([name, raw ? value : bibEscape(value)]);
  };
  const authors = named(source, 'author');
  const editors = named(source, 'editor');
  if (authors.length) fields.push(['author', authors.map(bibName).join(' and ')]);
  if (editors.length) fields.push(['editor', editors.map(bibName).join(' and ')]);
  fields.push(['title', `{${bibEscape(fullTitle(source))}}`]); // ngoặc kép giữ nguyên chữ hoa
  add('year', source.publishedYear ? String(source.publishedYear) : null);
  if (type === 'thesis') {
    add('type', THESIS_LABEL);
    add('school', source.publisher ?? source.school);
  } else {
    add('publisher', source.publisher);
  }
  add('isbn', values(source, 'isbn').join(', ') || null);
  add('issn', values(source, 'issn').join(', ') || null);
  add('doi', values(source, 'doi')[0]);
  add('url', linkOf(source), true);
  add('language', source.language);
  add('keywords', source.subjects.join(', ') || null);
  const body = fields.map(([name, value]) => `  ${name} = {${value}}`);
  return `@${type}{${bibKey(source)},\n${body.join(',\n')}\n}\n`;
}

// ------------------------------------------------------------------ RIS

const RIS_TYPE: Record<string, string> = {
  book: 'BOOK', textbook: 'BOOK', thesis: 'THES', article: 'JOUR', journal: 'JFULL', dataset: 'DATA',
  audio: 'SOUND', video: 'VIDEO', map: 'MAP',
};

function ris(source: CitationSource): string {
  const lines: string[] = [];
  const add = (tag: string, value: string | null | undefined) => {
    const clean = value?.replace(/[\r\n\t]+/g, ' ').trim();
    if (clean) lines.push(`${tag}  - ${clean}`);
  };
  add('TY', RIS_TYPE[source.kind] ?? 'GEN');
  for (const name of named(source, 'author')) add('AU', name);
  for (const name of named(source, 'editor')) add('A2', name);
  for (const name of named(source, 'advisor')) add('A3', name);
  add('TI', fullTitle(source));
  add('PY', source.publishedYear ? String(source.publishedYear) : null);
  add('PB', source.publisher ?? (source.kind === 'thesis' ? source.school : null));
  for (const value of [...values(source, 'isbn'), ...values(source, 'issn')]) add('SN', value);
  add('DO', values(source, 'doi')[0]);
  add('UR', linkOf(source));
  add('LA', source.language);
  for (const subject of source.subjects) add('KW', subject);
  add('AB', source.abstract?.vi ?? source.abstract?.en ?? null);
  lines.push('ER  - ');
  return `${lines.join('\r\n')}\r\n`;
}
