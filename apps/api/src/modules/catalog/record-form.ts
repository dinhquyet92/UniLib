import type { InstanceKind } from './catalog-reader.js';
import { normalizeDoi, normalizeIsbn, normalizeIssn } from './identifiers.js';

export const KINDS: readonly InstanceKind[] = [
  'book', 'textbook', 'thesis', 'article', 'journal', 'dataset', 'audio', 'video', 'map',
  'learning_object', 'learning_resource', 'other',
];
export const ROLES = ['author', 'advisor', 'editor', 'translator', 'contributor'] as const;
export type Role = (typeof ROLES)[number];

export interface Contributor {
  readonly name: string;
  readonly role: Role;
  /** Tên chuẩn do người biên mục chọn. Không có khoá này: giữ liên kết đã có theo tên, như trước. null: bỏ liên kết. */
  readonly authorityId?: string | null;
}

/** Những gì biểu mẫu đơn giản sửa được. Phần còn lại của biểu ghi nằm trong MARC và không bị đụng tới. */
export interface RecordForm {
  readonly kind: InstanceKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly abstract: { readonly vi: string | null; readonly en: string | null };
  readonly contributors: readonly Contributor[];
  readonly subjects: readonly string[];
  readonly isbn: readonly string[];
  readonly issn: readonly string[];
  readonly doi: readonly string[];
}
export type FieldErrors = Record<string, string>;

export const LIMITS = { title: 1000, publisher: 300, name: 300, subject: 300, abstract: 20_000, list: 100 };

export const oneLine = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim();
const paragraphs = (value: string) =>
  value.normalize('NFC').replaceAll('\r\n', '\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unique = <T>(values: readonly T[]) => [...new Set(values)];

export function parseForm(input: unknown): { form: RecordForm } | { errors: FieldErrors } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const errors: FieldErrors = {};

  const text = (value: unknown, field: string, max: number, clean = oneLine): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.includes('\u0000') || /\p{Surrogate}/u.test(value)) {
      errors[field] = 'Nội dung không hợp lệ';
      return null;
    }
    const result = clean(value);
    if (result.length > max) errors[field] = `Dài quá ${max.toLocaleString('vi')} ký tự`;
    return result || null;
  };
  const list = (value: unknown, field: string): unknown[] => {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value) && value.length <= LIMITS.list) return value;
    errors[field] = Array.isArray(value) ? `Nhiều quá ${LIMITS.list} mục` : 'Nội dung không hợp lệ';
    return [];
  };
  const identifiers = (field: string, normalize: (raw: string) => string | null, problem: string) =>
    unique(
      list(raw[field], field).flatMap((value) => {
        const entry = text(value, field, 300);
        if (!entry) return [];
        const normal = normalize(entry);
        if (!normal) errors[field] = `“${entry}” ${problem}`;
        return normal ?? [];
      }),
    );

  const title = text(raw.title, 'title', LIMITS.title);
  if (!title && !errors.title) errors.title = 'Hãy nhập nhan đề';
  if (!KINDS.includes(raw.kind as InstanceKind)) errors.kind = 'Hãy chọn loại tài liệu';
  const language = text(raw.language, 'language', 3) ?? 'und';
  if (!/^[a-z]{2,3}$/.test(language)) errors.language = 'Hãy chọn ngôn ngữ';
  const year = raw.publishedYear ?? null;
  if (year !== null && !(Number.isInteger(year) && (year as number) >= 1000 && (year as number) <= 2200)) {
    errors.publishedYear = 'Năm phải gồm bốn chữ số, ví dụ 2024';
  }
  const abstract = (raw.abstract && typeof raw.abstract === 'object' ? raw.abstract : {}) as Record<string, unknown>;
  const form: RecordForm = {
    kind: raw.kind as InstanceKind,
    title: title ?? '',
    subtitle: text(raw.subtitle, 'subtitle', LIMITS.title),
    language,
    publisher: text(raw.publisher, 'publisher', LIMITS.publisher),
    publishedYear: year as number | null,
    abstract: {
      vi: text(abstract.vi, 'abstractVi', LIMITS.abstract, paragraphs),
      en: text(abstract.en, 'abstractEn', LIMITS.abstract, paragraphs),
    },
    contributors: list(raw.contributors, 'contributors').flatMap((entry) => {
      const { name: rawName, role, authorityId } = (entry && typeof entry === 'object' ? entry : {}) as Record<'name' | 'role' | 'authorityId', unknown>;
      const name = text(rawName, 'contributors', LIMITS.name);
      if (!name) return [];
      if (!ROLES.includes(role as Role)) errors.contributors = `Hãy chọn vai trò của “${name}”`;
      if (authorityId === undefined) return { name, role: role as Role };
      const chosen = typeof authorityId === 'string' && UUID.test(authorityId);
      if (authorityId !== null && !chosen) errors.contributors = `Tên chuẩn của “${name}” không hợp lệ`;
      return { name, role: role as Role, authorityId: chosen ? (authorityId as string).toLowerCase() : null };
    }),
    subjects: unique(list(raw.subjects, 'subjects').flatMap((value) => text(value, 'subjects', LIMITS.subject) ?? [])),
    isbn: identifiers('isbn', normalizeIsbn, 'không phải ISBN đúng: kiểm tra lại từng chữ số'),
    issn: identifiers('issn', normalizeIssn, 'không phải ISSN đúng: kiểm tra lại từng chữ số'),
    doi: identifiers('doi', normalizeDoi, 'không phải DOI, ví dụ đúng: 10.1234/abc'),
  };
  return Object.keys(errors).length ? { errors } : { form };
}

/** Các phần khác nhau giữa hai lần lưu, để ghi nhật ký và để chỉ ra chỗ hai người cùng sửa. */
export function changesBetween(before: RecordForm, after: RecordForm): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after) as (keyof RecordForm)[]) {
    if (key === 'contributors' ? samePeople(before[key], after[key]) : same(before[key], after[key], UNORDERED.has(key))) continue;
    changes[key] = { from: before[key], to: after[key] };
  }
  return changes;
}

/** Bên gửi không nói gì về tên chuẩn (biểu mẫu cũ, MARC, bảng tính) thì liên kết không tính là khác. */
const samePeople = (before: readonly Contributor[], after: readonly Contributor[]) =>
  before.length === after.length && after.every(({ name, role, authorityId }, i) =>
    before[i]!.name === name && before[i]!.role === role && (authorityId === undefined || authorityId === (before[i]!.authorityId ?? null)));

const UNORDERED = new Set<keyof RecordForm>(['subjects', 'isbn', 'issn', 'doi']);
export function same(a: unknown, b: unknown, unordered = false): boolean {
  const key = (value: unknown) => JSON.stringify(unordered && Array.isArray(value) ? [...value].sort() : value);
  return key(a) === key(b);
}
