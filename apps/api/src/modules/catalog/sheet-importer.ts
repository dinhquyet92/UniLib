import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from './audit.js';
import { insertRecord } from './cataloging.service.js';
import { assignPlacement, wholeSchool } from './collections.js';
import { KINDS, parseForm, type RecordForm } from './record-form.js';
import type { InstanceKind } from './catalog-reader.js';
import { readCsv, writeCsv } from './sheet/csv.js';
import { readXlsx, writeXlsx } from './sheet/xlsx.js';
import { SheetError } from './sheet/zip.js';
import { invalid } from './support.js';

export const MAX_ROWS = 1000;
const MAX_FILE_NAME = 300;
const DEFAULT_LABEL = 'Toàn văn';

/** Tên cột chuẩn và các cách viết khác được nhận (đã bỏ dấu, chữ thường, khoảng trắng thành _). */
const COLUMNS = {
  nhan_de: ['title', 'ten_tai_lieu'],
  phu_de: ['subtitle'],
  loai: ['loai_tai_lieu', 'kind', 'type'],
  tac_gia: ['author', 'authors'],
  nguoi_huong_dan: ['advisor', 'advisors'],
  chu_bien: ['editor', 'editors'],
  nam: ['nam_xuat_ban', 'year'],
  ngon_ngu: ['language'],
  nha_xuat_ban: ['nxb', 'publisher'],
  isbn: [],
  issn: [],
  doi: [],
  chu_de: ['tu_khoa', 'subjects', 'subject'],
  tom_tat: ['abstract'],
  tom_tat_en: ['tom_tat_tieng_anh', 'abstract_en'],
  khoa: ['org_unit', 'faculty'],
  bo_suu_tap: ['collection', 'collections'],
  tep: ['ten_tep', 'file'],
  ten_ban_doc: ['label'],
} as const;
type Column = keyof typeof COLUMNS;

/** Tên cột hiện trong lời báo, và cột nào của biểu mẫu biên mục ứng với lỗi nào. */
const LABEL: Record<Column, string> = {
  nhan_de: 'nhan_de', phu_de: 'phu_de', loai: 'loai', tac_gia: 'tac_gia', nguoi_huong_dan: 'nguoi_huong_dan', chu_bien: 'chu_bien',
  nam: 'nam', ngon_ngu: 'ngon_ngu', nha_xuat_ban: 'nha_xuat_ban', isbn: 'isbn', issn: 'issn', doi: 'doi', chu_de: 'chu_de',
  tom_tat: 'tom_tat', tom_tat_en: 'tom_tat_en', khoa: 'khoa', bo_suu_tap: 'bo_suu_tap', tep: 'tep', ten_ban_doc: 'ten_ban_doc',
};
const FORM_FIELD: Record<string, Column> = {
  title: 'nhan_de', subtitle: 'phu_de', kind: 'loai', language: 'ngon_ngu', publisher: 'nha_xuat_ban', publishedYear: 'nam',
  abstractVi: 'tom_tat', abstractEn: 'tom_tat_en', contributors: 'tac_gia', subjects: 'chu_de', isbn: 'isbn', issn: 'issn', doi: 'doi',
};

const KIND_WORDS: Record<string, InstanceKind> = {
  sach: 'book', giao_trinh: 'textbook', luan_van: 'thesis', luan_an: 'thesis', khoa_luan: 'thesis', do_an: 'thesis',
  bai_bao: 'article', tap_chi: 'journal', du_lieu: 'dataset', bo_du_lieu: 'dataset', am_thanh: 'audio', video: 'video',
  ban_do: 'map', hoc_lieu: 'learning_resource', bai_giang: 'learning_resource', khac: 'other',
};
const LANGUAGE_WORDS: Record<string, string> = {
  tieng_viet: 'vi', viet: 'vi', tieng_anh: 'en', anh: 'en', english: 'en', tieng_phap: 'fr', tieng_trung: 'zh', tieng_nhat: 'ja',
  tieng_han: 'ko', tieng_nga: 'ru', tieng_duc: 'de', vietnamese: 'vi',
};

export const keyOf = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export interface SheetEntry {
  /** Số dòng trong bảng tính, kể cả dòng tiêu đề: dòng dữ liệu đầu tiên là 2, như Excel hiện. */
  readonly number: number;
  readonly status: 'new' | 'duplicate' | 'imported' | 'error';
  readonly title: string | null;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly isbn: readonly string[];
  readonly unit: string | null;
  readonly collections: string[];
  readonly file: string | null;
  readonly label: string | null;
  readonly errors: string[];
  readonly warnings: string[];
  readonly duplicateOf: { readonly id: string | null; readonly title: string } | null;
}
type Checked = { entry: SheetEntry; form: RecordForm | null; key: Buffer | null; collectionIds: string[] };

const TEMPLATE: string[][] = [
  ['nhan_de', 'phu_de', 'loai', 'tac_gia', 'nguoi_huong_dan', 'chu_bien', 'nam', 'ngon_ngu', 'nha_xuat_ban', 'isbn', 'issn', 'doi',
    'chu_de', 'tom_tat', 'tom_tat_en', 'khoa', 'bo_suu_tap', 'tep', 'ten_ban_doc'],
  ['Giáo trình Cơ sở dữ liệu', '', 'giáo trình', 'Nguyễn Văn An; Trần Thị Bình', '', '', '2024', 'vi', 'NXB Giáo dục Việt Nam',
    '', '', '', 'Cơ sở dữ liệu; SQL', '', '', '', '', 'giao-trinh-csdl.pdf', 'Toàn văn'],
  ['Ứng dụng học máy trong dự báo lũ', '', 'luận văn', 'Lê Văn Cường', 'Phạm Thị Dung', '', '2023', 'vi', '',
    '', '', '', 'Học máy; Thuỷ văn', 'Luận văn nghiên cứu …', '', '', '', 'luan-van/le-van-cuong.pdf', ''],
];

/**
 * Nhập biểu ghi từ bảng tính Excel (.xlsx) hoặc CSV (docs/17, mục 17.4). Hai lần gửi cùng một tệp như nhập MARC:
 * xem trước rồi nhập những dòng đã chọn. Tệp PDF trong ZIP do trình duyệt tải riêng vào từng biểu ghi.
 */
@Injectable()
export class SheetImporter {
  constructor(@Inject(Database) private readonly db: Database) {}

  template(format: 'xlsx' | 'csv'): Buffer {
    return format === 'xlsx' ? writeXlsx(TEMPLATE) : writeCsv(TEMPLATE);
  }

  async preview(data: Buffer, user: Principal) {
    wholeSchool(user);
    const { checked, unknown } = await this.check(data);
    return {
      digest: digestOf(data),
      unknownColumns: unknown,
      entries: checked.map(({ entry }) => entry),
    };
  }

  /** Mỗi dòng một giao dịch. Dòng đã nhập từ trước vẫn có trong kết quả, để trình duyệt tải nốt tệp còn thiếu. */
  async run(data: Buffer, options: { digest: string; fileName: string; numbers: readonly number[] }, user: Principal) {
    const actor = wholeSchool(user);
    if (digestOf(data) !== options.digest) throw invalid({ file: 'Tệp đã thay đổi sau khi xem trước. Hãy xem trước lại.' });
    const chosen = new Set(options.numbers);
    const picked = (await this.check(data)).checked.filter(({ entry }) => chosen.has(entry.number));
    if (picked.length !== chosen.size || picked.some(({ entry }) => entry.status === 'error')) {
      throw invalid({ numbers: 'Có dòng không nhập được trong danh sách đã chọn' });
    }
    if (!picked.length) throw invalid({ numbers: 'Hãy chọn ít nhất một dòng' });

    const importId = await this.db.transaction(async (tx) => {
      const [batch] = await tx.query<{ id: string }>(sql`
        INSERT INTO catalog.marc_import (file_name, created_by, format) VALUES (${options.fileName}, ${actor}, 'sheet') RETURNING id`);
      return batch!.id;
    });
    let created = 0;
    const records: { number: number; id: string; created: boolean; file: string | null; label: string | null }[] = [];
    for (const { entry, form, key, collectionIds } of picked) {
      const done = await this.db.transaction(async (tx) => {
        const inserted = await insertRecord(tx, form!, null, { id: importId, key: key! });
        if (inserted) {
          await assignPlacement(tx, inserted, { orgUnit: entry.unit, collections: collectionIds }, null);
          await audit(tx, actor, 'catalog.instance.import', inserted, { title: form!.title, file: options.fileName, importId, row: entry.number });
          return { id: inserted, created: true };
        }
        const [before] = await tx.query<{ id: string }>(sql`SELECT id FROM catalog.instance WHERE import_key = ${key}`);
        return { id: before!.id, created: false };
      });
      if (done.created) created++;
      records.push({ number: entry.number, ...done, file: entry.file, label: entry.label });
    }
    const files = await this.db.transaction((tx) =>
      tx.query<{ id: string }>(sql`
        SELECT i.id FROM catalog.instance i
         WHERE i.id = ANY (${records.map(({ id }) => id)}::uuid[])
           AND (EXISTS (SELECT FROM repository.digital_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id)
                OR EXISTS (SELECT FROM repository.upload u WHERE u.tenant_id = i.tenant_id AND u.instance_id = i.id
                              AND u.state IN ('queued','scanning','storing','done')))`),
    );
    const withFile = new Set(files.map(({ id }) => id));
    return {
      importId,
      created,
      skipped: records.length - created,
      records: records.map((record) => ({ ...record, hasFile: withFile.has(record.id) })),
    };
  }

  private async check(data: Buffer): Promise<{ checked: Checked[]; unknown: string[] }> {
    const rows = this.read(data);
    const [header = [], ...body] = rows;
    const columns = header.map((name) => columnOf(name));
    if (!columns.includes('nhan_de')) {
      throw invalid({ file: 'Không thấy cột nhan_de ở dòng đầu. Hãy dùng tệp mẫu, dòng đầu là tên cột.' });
    }
    const repeated = columns.filter((c, i) => c && columns.indexOf(c) !== i);
    if (repeated.length) throw invalid({ file: `Cột ${repeated[0]} xuất hiện hai lần` });
    const unknown = header.filter((name, i) => name.trim() && !columns[i]).map((name) => name.trim());
    const filled = body.map((cells, i) => ({ number: i + 2, cells })).filter(({ cells }) => cells.some((v) => v.trim()));
    if (filled.length === 0) throw invalid({ file: 'Bảng tính chưa có dòng dữ liệu nào dưới dòng tên cột' });
    if (filled.length > MAX_ROWS) throw invalid({ file: `Mỗi lần tối đa ${MAX_ROWS.toLocaleString('vi')} dòng. Hãy tách nhỏ rồi nhập từng phần.` });

    const { units, collections } = await this.lists();
    const items = filled.map(({ number, cells }) => {
      const cell = (name: Column) => {
        const at = columns.indexOf(name);
        return at < 0 ? '' : (cells[at] ?? '').normalize('NFC').trim();
      };
      return { number, ...toForm(cell, units, collections) };
    });
    const { imported, byIsbn, byTitle, titleKeys } = await this.known(items);

    const seenMarks = new Map<string, string>();
    const seenFiles = new Map<string, number>();
    const checked = items.map(({ number, form, rawTitle, errors, warnings, unit, collectionIds, collectionCodes, file, label }) => {
      const key = form ? keyFor(form, unit, collectionCodes) : null;
      const marks = form ? [...form.isbn.map((isbn) => `isbn:${isbn}`), `title:${titleKeys.get(form.title)}|${form.publishedYear}|${form.contributors[0]?.name ?? ''}`] : [];
      const before = marks.map((mark) => seenMarks.get(mark)).find((title) => title !== undefined);
      if (form) for (const mark of marks) if (!seenMarks.has(mark)) seenMarks.set(mark, `${form.title} (dòng ${number})`);
      const more = [...warnings];
      if (file) {
        const first = seenFiles.get(file.toLowerCase());
        if (first) more.push(`Dòng ${first} cũng dùng tệp ${file}`);
        else seenFiles.set(file.toLowerCase(), number);
      }
      const existing = form && (form.isbn.map((isbn) => byIsbn.get(isbn)).find(Boolean) ?? byTitle.get(titleKeys.get(form.title) ?? ''));
      const entry: SheetEntry = {
        number,
        status: !form ? 'error' : imported.has(key!.toString('hex')) ? 'imported' : existing || before ? 'duplicate' : 'new',
        title: form?.title ?? rawTitle,
        authors: form?.contributors.filter(({ role }) => role === 'author').map(({ name }) => name) ?? [],
        publishedYear: form?.publishedYear ?? null,
        isbn: form?.isbn ?? [],
        unit,
        collections: collectionCodes,
        file,
        label,
        errors,
        warnings: more,
        duplicateOf: existing ?? (before ? { id: null, title: before } : null),
      };
      return { entry, form, key, collectionIds };
    });
    return { checked, unknown };
  }

  private read(data: Buffer): string[][] {
    try {
      if (data.length >= 4 && data.readUInt32BE(0) === 0xd0cf11e0) {
        throw new SheetError('Tệp .xls kiểu cũ chưa đọc được. Hãy mở bằng Excel rồi lưu lại dạng .xlsx hoặc CSV UTF-8.');
      }
      return data.length >= 4 && data.readUInt32LE(0) === 0x04034b50 ? readXlsx(data, MAX_ROWS) : readCsv(data, MAX_ROWS);
    } catch (error) {
      if (error instanceof SheetError) throw invalid({ file: error.message });
      throw error;
    }
  }

  private lists() {
    return this.db.transaction(async (tx) => ({
      units: await tx.query<{ code: string; name: { vi: string; en?: string }; active: boolean }>(sql`
        SELECT code, name, active FROM iam.org_unit`),
      collections: await tx.query<{ id: string; code: string }>(sql`SELECT id, code FROM catalog.collection`),
    }));
  }

  /** Đối chiếu cả bảng tính với danh mục trong vài câu truy vấn, như nhập MARC. */
  private known(items: readonly { form: RecordForm | null; unit: string | null; collectionCodes: string[] }[]) {
    const forms = items.flatMap(({ form }) => form ?? []);
    const keys = items.flatMap(({ form, unit, collectionCodes }) => (form ? [keyFor(form, unit, collectionCodes)] : []));
    return this.db.transaction(async (tx) => {
      const titles = await tx.query<{ title: string; key: string }>(sql`
        SELECT title, catalog.title_key(title) AS key FROM unnest(${[...new Set(forms.map(({ title }) => title))]}::text[]) title`);
      const imported = await tx.query<{ key: string }>(sql`
        SELECT encode(import_key, 'hex') AS key FROM catalog.instance WHERE import_key = ANY (${keys}::bytea[])`);
      const same = await tx.query<{ id: string; title: string; isbn: string | null; key: string | null }>(sql`
        SELECT i.id, i.title, d.value AS isbn, NULL AS key FROM catalog.identifier d
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND d.scheme = 'isbn' AND d.value = ANY (${forms.flatMap(({ isbn }) => isbn)}::text[])
        UNION ALL
        SELECT id, title, NULL, title_key FROM catalog.instance i
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND title_key <> '' AND title_key = ANY (${titles.map(({ key }) => key)}::text[])`);
      const brief = ({ id, title }: { id: string; title: string }) => ({ id, title });
      return {
        imported: new Set(imported.map(({ key }) => key)),
        titleKeys: new Map(titles.map(({ title, key }) => [title, key])),
        byIsbn: new Map(same.filter(({ isbn }) => isbn).map((row) => [row.isbn as string, brief(row)])),
        byTitle: new Map(same.filter(({ key }) => key).map((row) => [row.key as string, brief(row)])),
      };
    });
  }
}

function columnOf(name: string): Column | null {
  const key = keyOf(name);
  if (!key) return null;
  for (const [column, aliases] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    if (key === column || aliases.includes(key)) return column;
  }
  return null;
}

const list = (value: string, separators = /[;\n]+/) => value.split(separators).map((part) => part.trim()).filter(Boolean);

function toForm(
  cell: (name: Column) => string,
  units: readonly { code: string; name: { vi: string; en?: string }; active: boolean }[],
  collections: readonly { id: string; code: string }[],
) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const say = (column: Column, message: string) => errors.push(`${LABEL[column]}: ${message}`);

  const kindText = cell('loai');
  const kind: InstanceKind | null = !kindText ? 'book'
    : (KINDS as readonly string[]).includes(kindText) ? (kindText as InstanceKind)
    : KIND_WORDS[keyOf(kindText)] ?? null;
  if (!kind) say('loai', `“${kindText}” không phải loại tài liệu đã biết, ví dụ đúng: sách, giáo trình, luận văn`);

  const languageText = cell('ngon_ngu');
  const language = !languageText ? 'vi' : /^[a-z]{2,3}$/.test(languageText.toLowerCase()) ? languageText.toLowerCase() : LANGUAGE_WORDS[keyOf(languageText)] ?? null;
  if (!language) say('ngon_ngu', `“${languageText}” chưa nhận ra, hãy ghi mã như vi, en`);

  const yearText = cell('nam');
  const year = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  if (yearText && year === null) say('nam', `“${yearText}” không phải năm gồm bốn chữ số`);

  const people = (column: Column, role: string) => list(cell(column)).map((name) => ({ name, role }));
  const parsed = parseForm({
    kind: kind ?? 'other',
    title: cell('nhan_de'),
    subtitle: cell('phu_de') || null,
    language: language ?? 'vi',
    publisher: cell('nha_xuat_ban') || null,
    publishedYear: year,
    abstract: { vi: cell('tom_tat') || null, en: cell('tom_tat_en') || null },
    contributors: [...people('tac_gia', 'author'), ...people('chu_bien', 'editor'), ...people('nguoi_huong_dan', 'advisor')],
    subjects: list(cell('chu_de')),
    isbn: list(cell('isbn'), /[;,\n]+/),
    issn: list(cell('issn'), /[;,\n]+/),
    doi: list(cell('doi'), /[;\s]+/),
  });
  if ('errors' in parsed) {
    for (const [field, message] of Object.entries(parsed.errors)) {
      const column = FORM_FIELD[field];
      // Loại, ngôn ngữ, năm đã báo ở trên bằng lời rõ hơn.
      if (column && !(['loai', 'ngon_ngu', 'nam'] as Column[]).includes(column)) say(column, message);
      else if (!column) errors.push(message);
    }
  }

  let unit: string | null = null;
  const unitText = cell('khoa');
  if (unitText) {
    const found = units.find(({ code }) => code === unitText)
      ?? units.find(({ code }) => code.toLowerCase() === unitText.toLowerCase())
      ?? units.find(({ name }) => keyOf(name.vi) === keyOf(unitText) || (name.en && keyOf(name.en) === keyOf(unitText)));
    if (!found) say('khoa', `không có khoa “${unitText}” trong danh mục`);
    else if (!found.active) say('khoa', `khoa “${found.name.vi}” đã ngừng dùng`);
    else unit = found.code;
  }

  const collectionCodes: string[] = [];
  const collectionIds: string[] = [];
  for (const code of list(cell('bo_suu_tap'), /[;,\n]+/)) {
    const found = collections.find((c) => c.code.toLowerCase() === code.toLowerCase());
    if (!found) say('bo_suu_tap', `không có bộ sưu tập mã “${code}”`);
    else if (!collectionIds.includes(found.id)) {
      collectionIds.push(found.id);
      collectionCodes.push(found.code);
    }
  }

  let file: string | null = cell('tep').replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '') || null;
  if (file) {
    if (file.length > MAX_FILE_NAME) say('tep', `tên tệp dài quá ${MAX_FILE_NAME} ký tự`);
    else if (!/\.pdf$/i.test(file)) say('tep', `“${file}” không phải tệp PDF`);
    else if (file.split('/').includes('..')) say('tep', 'tên tệp không được có ..');
    if (errors.some((e) => e.startsWith('tep:'))) file = null;
  }
  const labelText = cell('ten_ban_doc').replace(/[\s\p{C}]+/gu, ' ').trim();
  if (labelText.length > 100) say('ten_ban_doc', 'tối đa 100 ký tự');
  if (labelText && !file) warnings.push('Có ten_ban_doc nhưng không có tep, nên bỏ qua');

  const form = errors.length || 'errors' in parsed ? null : parsed.form;
  return {
    form,
    rawTitle: cell('nhan_de').slice(0, 300) || null,
    errors,
    warnings,
    unit: form ? unit : null,
    collectionIds: form ? collectionIds : [],
    collectionCodes: form ? collectionCodes : [],
    file: form ? file : null,
    label: form && file ? labelText || DEFAULT_LABEL : null,
  };
}

/** Cùng nội dung thì cùng khoá, nên gửi lại một dòng không sinh bản trùng. */
function keyFor(form: RecordForm, unit: string | null, collections: readonly string[]): Buffer {
  return createHash('sha256').update(JSON.stringify(['sheet', form, unit, [...collections].sort()])).digest();
}

const digestOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');
