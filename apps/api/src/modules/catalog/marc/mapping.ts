import type { InstanceKind } from '../catalog-reader.js';
import { normalizeDoi, normalizeIsbn, normalizeIssn } from '../identifiers.js';
import { LIMITS, oneLine, type RecordForm, type Role, same } from '../record-form.js';
import { type DataField, isData, type MarcField, type MarcRecord, type Subfield } from './record.js';

// Hai chiều giữa MARC và biểu mẫu đơn giản:
//   derive(marc)       đọc các trường hay dùng ra biểu mẫu;
//   merge(marc, form)  ghi lại vào MARC đúng những phần biểu mẫu đã đổi, mọi trường khác giữ nguyên.
// Vì vậy biểu ghi chưa ai sửa thì merge trả về y hệt bản gốc.

const NEW_LEADER = '00000nam a2200000 i 4500';
const LANGUAGES: Record<string, string> = {
  vie: 'vi', eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko',
  rus: 'ru', spa: 'es', lao: 'lo', khm: 'km', tha: 'th', ita: 'it', por: 'pt', lat: 'la', ara: 'ar', ind: 'id',
};
const RELATORS: Record<Role, { code: string; term: string; words: RegExp }> = {
  author: { code: 'aut', term: '', words: /^(tác giả|đồng tác giả|author|joint author)$/i },
  advisor: { code: 'ths', term: 'người hướng dẫn', words: /hướng dẫn|advis[oe]r|supervisor/i },
  editor: { code: 'edt', term: 'chủ biên', words: /chủ biên|biên tập|hiệu đính|editor|^ed$/i },
  translator: { code: 'trl', term: 'người dịch', words: /dịch|translator|^tr$/i },
  contributor: { code: 'ctb', term: 'cộng tác', words: /^$/ },
};
const RELATOR_CODES: Record<string, Role> = {
  aut: 'author', cre: 'author', ths: 'advisor', dgs: 'advisor', edt: 'editor', edc: 'editor', trl: 'translator',
};
/** Vị trí 06 và 07 của đầu biểu cho từng loại tài liệu. */
const LEADER_TYPES: Record<InstanceKind, string> = {
  book: 'am', textbook: 'am', thesis: 'am', other: 'am', article: 'aa', journal: 'as',
  dataset: 'mm', audio: 'im', video: 'gm', map: 'em', learning_object: 'mm', learning_resource: 'mm',
};
const NAME_TAGS = ['100', '110', '111', '700', '710', '711'];
const SUBJECT_TAGS = ['600', '610', '611', '630', '648', '650', '651', '653'];

/** Bỏ dấu phân cách ISBD ở cuối: "Giải tích /" thành "Giải tích". Dấu chấm sau chữ viết tắt thì giữ. */
const clean = (value: string) =>
  oneLine(value).replace(/[\s/:;,=]+$/, '').replace(/(\p{Ll}{2,}|\d|\)|\])\.$/u, '$1');
const all = (field: DataField, codes: string) => field.subfields.filter(({ code }) => codes.includes(code)).map(({ value }) => value);
const first = (field: DataField | undefined, code: string) => field?.subfields.find((s) => s.code === code)?.value;
const yearIn = (text: string | undefined) => {
  const found = /(?<!\d)(1\d{3}|2[01]\d{2})(?!\d)/.exec(text ?? '')?.[1];
  return found ? Number(found) : null;
};

const dataFields = (record: MarcRecord, ...tags: string[]) => record.fields.filter(isData).filter(({ tag }) => tags.includes(tag));
const control = (record: MarcRecord, tag: string) => {
  const field = record.fields.find((f) => f.tag === tag);
  return field && !isData(field) ? field.value : '';
};
const publication = (record: MarcRecord) => dataFields(record, '264').find(({ ind2 }) => ind2 === '1') ?? dataFields(record, '260')[0];
const isAbstract = (field: MarcField): field is DataField => isData(field) && field.tag === '520' && ' 023'.includes(field.ind1);

export function derive(record: MarcRecord): { form: RecordForm; warnings: string[] } {
  const warnings: string[] = [];
  const short = (value: string, max: number, name: string) => {
    if (value.length <= max) return value;
    warnings.push(`${name} dài quá ${max} ký tự, phần tìm kiếm chỉ dùng đoạn đầu`);
    return oneLine(value.slice(0, max));
  };
  const title = dataFields(record, '245')[0];
  const published = publication(record);

  const identifiers = (tag: string, normalize: (raw: string) => string | null, name: string) =>
    dataFields(record, tag).flatMap((field) =>
      all(field, 'a').flatMap((value) => {
        const normal = identifierIn(value, normalize);
        if (!normal) warnings.push(`${name} “${value.trim().slice(0, 40)}” sai số kiểm tra, chỉ giữ trong MARC`);
        return normal ?? [];
      }),
    );
  const abstracts = record.fields.filter(isAbstract).map((field) => all(field, 'ab').map((v) => v.trim()).join(' ').normalize('NFC').trim());
  const abstractIn = (vietnamese: boolean) => {
    const text = abstracts.filter((part) => part && isVietnamese(part) === vietnamese).join('\n\n');
    return text ? short(text, LIMITS.abstract, 'Tóm tắt') : null;
  };
  const language = (first(dataFields(record, '041').find(({ ind2 }) => ind2 !== '7'), 'a') ?? control(record, '008').slice(35, 38)).slice(0, 3).toLowerCase();

  const form: RecordForm = {
    kind: kindOf(record),
    title: title ? short([...all(title, 'a'), ...all(title, 'np')].map(clean).filter(Boolean).join('. '), LIMITS.title, 'Nhan đề') : '',
    subtitle: (title && short(all(title, 'b').map(clean).filter(Boolean).join(' '), LIMITS.title, 'Phụ đề')) || null,
    language: /^[a-z]{3}$/.test(language) ? (LANGUAGES[language] ?? language) : 'und',
    publisher: (published && short(clean(first(published, 'b') ?? ''), LIMITS.publisher, 'Nhà xuất bản')) || null,
    publishedYear: yearIn(first(published, 'c')) ?? yearIn(control(record, '008').slice(7, 11)),
    abstract: { vi: abstractIn(true), en: abstractIn(false) },
    contributors: names(record).slice(0, LIMITS.list).map(({ name, role }) => ({ name, role })),
    subjects: [...new Set(subjects(record).flatMap(({ labels }) => labels))].slice(0, LIMITS.list),
    isbn: [...new Set(identifiers('020', normalizeIsbn, 'ISBN'))].slice(0, LIMITS.list),
    issn: [...new Set(identifiers('022', normalizeIssn, 'ISSN'))].slice(0, LIMITS.list),
    doi: [...new Set(dataFields(record, '024').filter(isDoi).flatMap((field) => normalizeDoi(first(field, 'a') ?? '') ?? []))].slice(0, LIMITS.list),
  };
  return { form, warnings: [...new Set(warnings)] };
}

/** MARC chỉ phân biệt được một phần các loại của UniLib: giáo trình cũng là sách, học liệu điện tử cũng là tệp máy tính. */
export const kindFits = (kind: InstanceKind, derived: InstanceKind) =>
  kind === derived || (derived === 'book' && (kind === 'textbook' || kind === 'other')) ||
  (derived === 'dataset' && (kind === 'learning_object' || kind === 'learning_resource'));

export function merge(original: MarcRecord | null, form: RecordForm, created: { id: string; at: Date }): MarcRecord {
  const base: MarcRecord = original ?? {
    leader: NEW_LEADER,
    fields: [{ tag: '001', value: created.id }, { tag: '008', value: new008(created.at) }],
  };
  const { form: old } = derive(base);
  let { leader } = base;
  let fields: MarcField[] = [...base.fields];

  /** Thay các trường cũ bằng trường mới, đặt vào chỗ trường cũ đầu tiên; chưa có thì theo thứ tự nhãn. */
  const replace = (remove: readonly MarcField[], add: readonly MarcField[]) => {
    const at = fields.findIndex((field) => remove.includes(field));
    fields = fields.filter((field) => !remove.includes(field));
    if (at >= 0 && add.every(({ tag }) => tag === remove[0]?.tag)) fields.splice(at, 0, ...add);
    else for (const field of add) insert(fields, field);
  };
  const edit008 = (at: number, value: string) => {
    fields = fields.map((field) =>
      field.tag === '008' && !isData(field) && field.value.length >= at + value.length
        ? { tag: '008', value: field.value.slice(0, at) + value + field.value.slice(at + value.length) }
        : field,
    );
  };
  const now = () => ({ leader, fields });

  if (!kindFits(form.kind, old.kind)) {
    leader = leader.slice(0, 6) + LEADER_TYPES[form.kind] + leader.slice(8);
    const notes = dataFields(now(), '502');
    if (form.kind !== 'thesis') replace(notes, []);
    else if (!notes.length) replace([], [data('502', '  ', [['a', 'Khoá luận, luận văn']])]);
  }
  if (form.title !== old.title || form.subtitle !== old.subtitle) {
    const field = dataFields(now(), '245')[0];
    const rest = field?.subfields.filter(({ code }) => !'abnp'.includes(code)) ?? [];
    const statement = rest.some(({ code }) => code === 'c') ? ' /' : '';
    const subfields = [
      { code: 'a', value: form.title + (form.subtitle ? ' :' : statement) },
      ...(form.subtitle ? [{ code: 'b', value: form.subtitle + statement }] : []),
      ...rest,
    ];
    replace(field ? [field] : [], [{ tag: '245', ind1: field?.ind1 ?? '0', ind2: field?.ind2 ?? '0', subfields }]);
  }
  if (form.publisher !== old.publisher || form.publishedYear !== old.publishedYear) {
    const field = publication(now());
    let subfields = [...(field?.subfields ?? [])];
    if (form.publisher !== old.publisher) {
      subfields = setSubfield(subfields, 'b', form.publisher && form.publisher + (subfields.some(({ code }) => code === 'c') || form.publishedYear ? ',' : ''), 'c');
    }
    if (form.publishedYear !== old.publishedYear) {
      const before = first(field, 'c') ?? '';
      const year = form.publishedYear === null ? null : String(form.publishedYear);
      const known = yearIn(before);
      subfields = setSubfield(subfields, 'c', year && known ? before.replace(String(known), year) : year);
      edit008(7, year ?? 'uuuu');
    }
    const next = { tag: field?.tag ?? '264', ind1: field?.ind1 ?? ' ', ind2: field?.ind2 ?? '1', subfields };
    replace(field ? [field] : [], subfields.length ? [next] : []);
  }
  if (form.language !== old.language) {
    const code = Object.keys(LANGUAGES).find((key) => LANGUAGES[key] === form.language) ?? form.language.padEnd(3);
    edit008(35, code);
    const field = dataFields(now(), '041').find(({ ind2 }) => ind2 !== '7');
    const has008 = control(now(), '008').length >= 38;
    if (field) replace([field], [{ ...field, subfields: setSubfield(field.subfields, 'a', code) }]);
    else if (!has008) replace([], [data('041', '0 ', [['a', code]])]);
  }
  if (!same(form.abstract, old.abstract)) {
    const add = [form.abstract.vi, form.abstract.en].filter((text) => text !== null);
    replace(fields.filter(isAbstract), add.map((text) => data('520', '3 ', [['a', text]])));
  }
  if (!same(form.contributors, old.contributors)) {
    const pool = names(now()).slice(0, LIMITS.list); // phần vượt giới hạn không hiện ra để sửa nên giữ nguyên
    const removed = pool.map(({ field }) => field);
    const main = form.contributors.findIndex(({ role }) => role === 'author');
    const add = form.contributors.map(({ name, role }, index) => {
      let at = pool.findIndex((entry) => entry.name === name && entry.role === role);
      if (at < 0) at = pool.findIndex((entry) => entry.name === name);
      const known = at < 0 ? null : pool.splice(at, 1)[0]!;
      const block = index === main ? '1' : '7';
      if (!known) {
        return data(`${block}00`, name.includes(',') ? '1 ' : '0 ', [['a', name], ...relator(role)]);
      }
      const subfields = known.role === role
        ? known.field.subfields
        : [...known.field.subfields.filter(({ code }) => code !== 'e' && code !== '4'), ...data('', '  ', relator(role)).subfields];
      return { ...known.field, tag: block + known.field.tag.slice(1), subfields };
    });
    fields = fields.filter((field) => !removed.includes(field as DataField));
    for (const field of add) insert(fields, field);
  }
  if (!same(form.subjects, old.subjects, true)) {
    const wanted = new Set(form.subjects);
    const kept = new Set<string>();
    for (const { field, labels } of subjects(now())) {
      const drop = labels.filter((label) => !wanted.has(label) && old.subjects.includes(label));
      labels.filter((label) => wanted.has(label)).forEach((label) => kept.add(label));
      if (!drop.length) continue;
      const left = field.tag === '653' ? field.subfields.filter(({ code, value }) => code !== 'a' || !drop.includes(oneLine(clean(value).slice(0, LIMITS.subject)))) : [];
      replace([field], left.length ? [{ ...field, subfields: left }] : []);
    }
    replace([], form.subjects.filter((label) => !kept.has(label)).map((label) => data('650', ' 4', [['a', label]])));
  }
  const identifiers = (tag: string, wanted: readonly string[], known: readonly string[], read: (field: DataField) => (string | null)[], make: (value: string) => MarcField) => {
    const missing = new Set(wanted);
    for (const field of dataFields(now(), tag)) {
      const values = read(field);
      values.forEach((value) => value && missing.delete(value));
      const gone = (value: string | null | undefined) => !!value && !wanted.includes(value) && known.includes(value);
      if (!values.some(gone)) continue;
      let seen = -1; // bỏ đúng $a của số đã xoá; số khác, giá tiền, ghi chú trong cùng trường thì giữ
      const left = field.subfields.filter(({ code }) => {
        if (code !== 'a') return true;
        return !gone(values[++seen]);
      });
      replace([field], left.some(({ code }) => code !== '2') ? [{ ...field, subfields: left }] : []);
    }
    replace([], [...missing].map(make));
  };
  if (!same(form.isbn, old.isbn, true)) {
    identifiers('020', form.isbn, old.isbn, (f) => all(f, 'a').map((v) => identifierIn(v, normalizeIsbn)), (v) => data('020', '  ', [['a', v]]));
  }
  if (!same(form.issn, old.issn, true)) {
    identifiers('022', form.issn, old.issn, (f) => all(f, 'a').map((v) => identifierIn(v, normalizeIssn)), (v) => data('022', '  ', [['a', v]]));
  }
  if (!same(form.doi, old.doi, true)) {
    identifiers('024', form.doi, old.doi, (f) => (isDoi(f) ? all(f, 'a').map(normalizeDoi) : []), (v) => data('024', '7 ', [['a', v], ['2', 'doi']]));
  }
  return { leader, fields };
}

function kindOf(record: MarcRecord): InstanceKind {
  if (dataFields(record, '502').length) return 'thesis';
  const [type = '', level = ''] = record.leader.slice(6, 8);
  if ('at'.includes(type)) return 'sbi'.includes(level) ? 'journal' : 'ab'.includes(level) ? 'article' : 'book';
  if ('ij'.includes(type)) return 'audio';
  if ('ef'.includes(type)) return 'map';
  return type === 'g' ? 'video' : type === 'm' ? 'dataset' : 'other';
}

/** Tên người và tổ chức chịu trách nhiệm; tác giả chính (1xx) đứng đầu. Trường có $t nói về tác phẩm khác. */
function names(record: MarcRecord): { field: DataField; name: string; role: Role }[] {
  return dataFields(record, ...NAME_TAGS)
    .filter((field) => first(field, 't') === undefined)
    .map((field) => {
      const parts = [...all(field, 'a'), ...(field.tag.endsWith('10') ? all(field, 'b') : [])];
      const name = oneLine(parts.map(clean).join('. ').slice(0, LIMITS.name));
      return { field, name, role: roleOf(field) };
    })
    .filter(({ name }) => name !== '')
    .sort((a, b) => Number(a.field.tag[0] !== '1') - Number(b.field.tag[0] !== '1'));
}

function roleOf(field: DataField): Role {
  const codes = all(field, '4').map((value) => value.trim().slice(-3).toLowerCase());
  const terms = all(field, 'e').map(clean);
  for (const code of codes) if (RELATOR_CODES[code]) return RELATOR_CODES[code];
  for (const term of terms) {
    const role = (Object.keys(RELATORS) as Role[]).find((key) => RELATORS[key].words.test(term));
    if (role) return role;
  }
  return field.tag.startsWith('1') || (!codes.length && !terms.length) ? 'author' : 'contributor';
}

const relator = (role: Role): [string, string][] =>
  role === 'author' ? [] : [['e', RELATORS[role].term], ['4', RELATORS[role].code]];

function subjects(record: MarcRecord): { field: DataField; labels: string[] }[] {
  return dataFields(record, ...SUBJECT_TAGS).map((field) => ({
    field,
    labels: (field.tag === '653' ? all(field, 'a').map(clean) : [all(field, 'abtxyzv').map(clean).filter(Boolean).join(' -- ')])
      .map((label) => oneLine(label.slice(0, LIMITS.subject))).filter(Boolean),
  }));
}

/** "978-604-... (tập 1) : 50000đ" → phần số ở đầu. */
const identifierIn = (value: string, normalize: (raw: string) => string | null) =>
  normalize(/^[\dXx\s\u2010-\u2015-]+/.exec(value.trim())?.[0] ?? '');
const isDoi = (field: DataField) => field.ind1 === '7' && first(field, '2')?.trim().toLowerCase() === 'doi';

/** MARC không ghi ngôn ngữ của từng tóm tắt, nên nhận tiếng Việt qua chữ có dấu đặc trưng. */
const isVietnamese = (text: string) => /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(text);

const data = (tag: string, indicators: string, subfields: [string, string][]): DataField => ({
  tag,
  ind1: indicators[0] ?? ' ',
  ind2: indicators[1] ?? ' ',
  subfields: subfields.map(([code, value]) => ({ code, value })),
});

function insert(fields: MarcField[], field: MarcField): void {
  const at = fields.findIndex(({ tag }) => tag > field.tag);
  fields.splice(at < 0 ? fields.length : at, 0, field);
}

function setSubfield(subfields: readonly Subfield[], code: string, value: string | null, before = ''): Subfield[] {
  const at = subfields.findIndex((s) => s.code === code);
  if (value === null) return subfields.filter((_, i) => i !== at);
  if (at >= 0) return subfields.map((s, i) => (i === at ? { code, value } : s));
  const place = subfields.findIndex((s) => s.code === before);
  return place < 0 ? [...subfields, { code, value }] : [...subfields.slice(0, place), { code, value }, ...subfields.slice(place)];
}

function new008(at: Date): string {
  const day = at.toISOString().slice(2, 10).replaceAll('-', '');
  return `${day}suuuu    xx ${' '.repeat(17)}und d`;
}
