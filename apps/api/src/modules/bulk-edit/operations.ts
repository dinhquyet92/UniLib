import type { BulkRecord, BulkWrite } from '../catalog/public/bulk-edit.js';
import type { InstanceKind } from '../catalog/public.js';
import { KIND_MOVES, kindMoves } from './kinds.js';

/**
 * Danh mục thao tác cố định của sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5). Không có câu lệnh
 * tự do, không có thao tác lên nhan đề, tác giả, định danh hay quyền đọc: thêm thao tác là thêm một nhánh ở đây.
 */
export type Operation =
  | { readonly type: 'add_subject'; readonly label: string }
  | { readonly type: 'remove_subject'; readonly label: string }
  | { readonly type: 'add_collection'; readonly collectionId: string }
  | { readonly type: 'remove_collection'; readonly collectionId: string }
  | { readonly type: 'set_collection'; readonly collectionId: string }
  | { readonly type: 'set_language'; readonly value: string }
  | { readonly type: 'set_publisher'; readonly value: string | null }
  | { readonly type: 'set_year'; readonly value: number | null }
  | { readonly type: 'replace_text'; readonly field: TextField; readonly find: string; readonly replace: string }
  | { readonly type: 'set_kind'; readonly from: InstanceKind; readonly to: InstanceKind };

export type TextField = 'publisher' | 'abstractVi' | 'abstractEn';
export const TEXT_FIELDS: readonly TextField[] = ['publisher', 'abstractVi', 'abstractEn'];
export const MAX_OPERATIONS = 10;
export const LIMITS = { subject: 300, publisher: 300, abstract: 20_000, find: 200 };

/** Trường của biểu ghi mà một lượt có thể đổi; `before` và `after` trong bulk_change dùng đúng các khoá này. */
export type Field = 'subjects' | 'collections' | 'language' | 'publisher' | 'publishedYear' | 'abstract' | 'kind';

export interface Catalogue {
  readonly type: Operation['type'];
  readonly label: string;
}
export const CATALOGUE: readonly Catalogue[] = [
  { type: 'add_subject', label: 'Thêm đề mục' },
  { type: 'remove_subject', label: 'Bỏ đề mục' },
  { type: 'add_collection', label: 'Thêm vào bộ sưu tập' },
  { type: 'remove_collection', label: 'Bỏ khỏi bộ sưu tập' },
  { type: 'set_collection', label: 'Chuyển sang đúng một bộ sưu tập' },
  { type: 'set_language', label: 'Đặt ngôn ngữ' },
  { type: 'set_publisher', label: 'Đặt nhà xuất bản' },
  { type: 'set_year', label: 'Đặt năm xuất bản' },
  { type: 'replace_text', label: 'Thay chữ trong nhà xuất bản hoặc tóm tắt' },
  { type: 'set_kind', label: 'Đổi loại tài liệu' },
];

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const oneLine = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim();
const clean = (value: unknown): value is string => typeof value === 'string' && !value.includes('\u0000') && !/\p{Surrogate}/u.test(value);

/** Đọc danh sách thao tác từ thân yêu cầu. Lỗi theo `operations.<vị trí>` để biểu mẫu chỉ đúng chỗ sai. */
export function parseOperations(input: unknown): { operations: Operation[] } | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!Array.isArray(input) || input.length === 0) return { errors: { operations: 'Hãy chọn ít nhất một thao tác' } };
  if (input.length > MAX_OPERATIONS) return { errors: { operations: `Nhiều nhất ${MAX_OPERATIONS} thao tác một lượt` } };
  const operations = input.flatMap((raw, at): Operation[] => {
    const key = `operations.${at}`;
    const op = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const text = (name: string, max: number): string | null => {
      const value = op[name];
      if (!clean(value)) return null;
      const result = oneLine(value);
      return result && result.length <= max ? result : null;
    };
    const collection = (): string | null => (clean(op.collectionId) && UUID.test(op.collectionId) ? op.collectionId.toLowerCase() : null);
    switch (op.type) {
      case 'add_subject':
      case 'remove_subject': {
        const label = text('label', LIMITS.subject);
        if (!label) return fail(key, 'Hãy nhập đề mục (tối đa 300 ký tự)');
        return [{ type: op.type, label }];
      }
      case 'add_collection':
      case 'remove_collection':
      case 'set_collection': {
        const collectionId = collection();
        if (!collectionId) return fail(key, 'Hãy chọn bộ sưu tập');
        return [{ type: op.type, collectionId }];
      }
      case 'set_language': {
        const value = text('value', 3)?.toLowerCase();
        if (!value || !/^[a-z]{2,3}$/.test(value)) return fail(key, 'Hãy chọn ngôn ngữ (mã hai hoặc ba chữ, ví dụ vi, en)');
        return [{ type: 'set_language', value }];
      }
      case 'set_publisher': {
        if (op.value === null || op.value === '') return [{ type: 'set_publisher', value: null }];
        const value = text('value', LIMITS.publisher);
        if (!value) return fail(key, 'Nhà xuất bản dài tối đa 300 ký tự');
        return [{ type: 'set_publisher', value }];
      }
      case 'set_year': {
        if (op.value === null) return [{ type: 'set_year', value: null }];
        if (!Number.isInteger(op.value) || (op.value as number) < 1000 || (op.value as number) > 2200) return fail(key, 'Năm phải gồm bốn chữ số, ví dụ 2024');
        return [{ type: 'set_year', value: op.value as number }];
      }
      case 'replace_text': {
        if (!TEXT_FIELDS.includes(op.field as TextField)) return fail(key, 'Hãy chọn trường cần thay chữ');
        // Không cắt khoảng trắng đầu cuối của chữ tìm: thay " NXB " khác thay "NXB".
        if (!clean(op.find) || op.find === '' || op.find.length > LIMITS.find) return fail(key, 'Chữ cần tìm không được trống, tối đa 200 ký tự');
        if (op.replace !== undefined && (!clean(op.replace) || op.replace.length > LIMITS.abstract)) return fail(key, 'Chữ thay thế không hợp lệ');
        return [{ type: 'replace_text', field: op.field as TextField, find: op.find, replace: (op.replace as string | undefined) ?? '' }];
      }
      case 'set_kind': {
        const from = op.from as InstanceKind;
        const to = op.to as InstanceKind;
        if (!KIND_MOVES[from]?.includes(to)) return fail(key, 'Loại này không đổi hàng loạt được sang loại kia');
        return [{ type: 'set_kind', from, to }];
      }
      default:
        return fail(key, 'Thao tác không có trong danh mục');
    }
  });
  function fail(key: string, message: string): Operation[] {
    errors[key] = message;
    return [];
  }
  return Object.keys(errors).length ? { errors } : { operations };
}

export type Before = Partial<Record<Field, unknown>>;
export interface Outcome {
  /** Giá trị cũ và mới của các trường đã đổi (rỗng: biểu ghi này không đổi gì). */
  readonly before: Before;
  readonly after: Before;
  /** Phần cần ghi; null ở phần không đổi. */
  readonly write: BulkWrite;
  /** Có thì không sửa biểu ghi này, và đây là lý do. */
  readonly error?: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Áp các thao tác lên một biểu ghi trong bộ nhớ. Không đụng CSDL, nên xem trước và áp dụng dùng chung một đường. */
export function applyOperations(record: BulkRecord, operations: readonly Operation[]): Outcome {
  const nothing: Outcome = { before: {}, after: {}, write: { form: null, collections: null } };
  if (record.inReview) return { ...nothing, error: 'Luận văn đang nộp hoặc chờ duyệt: sửa ở mục Luận văn' };
  let { subjects, language, publisher, publishedYear, abstract, kind } = {
    ...record.form, abstract: { ...record.form.abstract }, subjects: [...record.form.subjects],
  };
  let collections = [...record.collections];
  for (const op of operations) {
    switch (op.type) {
      case 'add_subject': if (!subjects.includes(op.label)) subjects = [...subjects, op.label]; break;
      case 'remove_subject': subjects = subjects.filter((label) => label !== op.label); break;
      case 'add_collection': if (!collections.includes(op.collectionId)) collections = [...collections, op.collectionId]; break;
      case 'remove_collection': collections = collections.filter((id) => id !== op.collectionId); break;
      case 'set_collection': collections = [op.collectionId]; break;
      case 'set_language': language = op.value; break;
      case 'set_publisher': publisher = op.value; break;
      case 'set_year': publishedYear = op.value; break;
      case 'replace_text': {
        if (op.field === 'publisher') {
          const next = publisher === null ? null : oneLine(publisher.replaceAll(op.find, op.replace)) || null;
          if (next !== null && next.length > LIMITS.publisher) return { ...nothing, error: 'Nhà xuất bản sau khi thay dài quá 300 ký tự' };
          publisher = next;
        } else {
          const lang = op.field === 'abstractVi' ? 'vi' : 'en';
          const current = abstract[lang];
          const next = current === null ? null : current.replaceAll(op.find, op.replace).trim() || null;
          if (next !== null && next.length > LIMITS.abstract) return { ...nothing, error: 'Tóm tắt sau khi thay dài quá 20.000 ký tự' };
          abstract = { ...abstract, [lang]: next };
        }
        break;
      }
      case 'set_kind':
        // Chỉ biểu ghi đang đúng loại `from`; loại khác thì bỏ qua, không phải lỗi.
        if (kind === op.from) {
          if (!kindMoves(op.from, op.to, record.derivedKind)) return { ...nothing, error: 'Loại này không khớp với MARC của biểu ghi, hãy sửa từng biểu ghi' };
          kind = op.to;
        }
        break;
    }
  }
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const note = (field: Field, was: unknown, now: unknown, unordered = false) => {
    const norm = (v: unknown) => (unordered && Array.isArray(v) ? [...v].sort() : v);
    if (same(norm(was), norm(now))) return;
    before[field] = was;
    after[field] = now;
  };
  const old = record.form;
  note('subjects', [...old.subjects].sort(), [...subjects].sort());
  note('collections', [...record.collections].sort(), [...collections].sort());
  note('language', old.language, language);
  note('publisher', old.publisher, publisher);
  note('publishedYear', old.publishedYear, publishedYear);
  note('abstract', old.abstract, abstract);
  note('kind', old.kind, kind);
  const formChanged = ['subjects', 'language', 'publisher', 'publishedYear', 'abstract', 'kind'].some((field) => field in after);
  return {
    before, after,
    write: {
      form: formChanged ? { ...old, subjects, language, publisher, publishedYear, abstract, kind } : null,
      collections: 'collections' in after ? collections : null,
    },
  };
}

/** Đưa các trường đã sửa về giá trị cũ, giữ nguyên phần còn lại của biểu ghi hiện tại. */
export function revert(record: BulkRecord, before: Before): BulkWrite {
  const b = before as Record<string, any>;
  const formKeys = ['subjects', 'language', 'publisher', 'publishedYear', 'abstract', 'kind'] as const;
  const touched = formKeys.some((key) => key in b);
  return {
    form: touched ? { ...record.form, ...Object.fromEntries(formKeys.filter((key) => key in b).map((key) => [key, b[key]])) } : null,
    collections: 'collections' in b ? (b.collections as string[]) : null,
  };
}

/** Giá trị hiện tại của các trường trong `fields`, cùng dạng với `before`/`after`, để so với `after` khi hoàn tác. */
export function currentOf(record: BulkRecord, fields: Iterable<string>): Before {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field === 'subjects') out[field] = [...record.form.subjects].sort();
    else if (field === 'collections') out[field] = [...record.collections].sort();
    else if (field in record.form) out[field] = (record.form as unknown as Record<string, unknown>)[field];
  }
  return out;
}

/** Hai giá trị `before`/`after` có như nhau không (không phân biệt thứ tự đề mục, bộ sưu tập). */
export const sameValues = (a: unknown, b: unknown) => same(a, b);
