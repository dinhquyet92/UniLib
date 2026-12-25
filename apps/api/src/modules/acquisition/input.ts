import { actorOf, invalid, normalizeIsbn } from '../catalog/public.js';

export { actorOf, invalid };
export type Raw = Record<string, unknown>;
export type Errors = Record<string, string>;

const clean = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim() : '');

/** Chữ một dòng, trống là null. Bắt buộc thì truyền `required`. */
export function text(errors: Errors, body: Raw, field: string, max: number, required?: string): string | null {
  const value = body[field];
  if (value !== undefined && value !== null && typeof value !== 'string') errors[field] = 'Nội dung không hợp lệ';
  const result = clean(value);
  if (result.length > max) errors[field] = `Dài quá ${max} ký tự`;
  else if (!result && required) errors[field] = required;
  return result || null;
}

export function integer(errors: Errors, body: Raw, field: string, min: number, max: number, problem: string): number {
  const value = body[field];
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) return value;
  errors[field] = problem;
  return 0;
}

export function isbn(errors: Errors, body: Raw): string | null {
  const raw = text(errors, body, 'isbn', 30);
  if (!raw) return null;
  const value = normalizeIsbn(raw);
  if (!value) errors.isbn = 'Không phải ISBN đúng: kiểm tra lại từng chữ số';
  return value;
}

export function check(errors: Errors): void {
  if (Object.keys(errors).length) throw invalid(errors);
}
