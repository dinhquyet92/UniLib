import { actorOf, invalid } from '../catalog/public.js';

export { actorOf, invalid };
export type Raw = Record<string, unknown>;
export type Errors = Record<string, string>;

const clean = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim() : '');
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Chữ một dòng, trống là null. Bắt buộc thì truyền `required` (lời báo khi trống). */
export function text(errors: Errors, body: Raw, field: string, max: number, required?: string): string | null {
  const value = body[field];
  if (value !== undefined && value !== null && typeof value !== 'string') errors[field] = 'Nội dung không hợp lệ';
  const result = clean(value);
  if (result.length > max) errors[field] = `Dài quá ${max} ký tự`;
  else if (!result && required) errors[field] = required;
  return result || null;
}

/** Số nguyên trong khoảng. Thiếu thì dùng `fallback` nếu có, không thì báo lỗi. */
export function int(errors: Errors, body: Raw, field: string, min: number, max: number, problem: string, fallback?: number): number {
  const value = body[field];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) return value;
  errors[field] = problem;
  return fallback ?? 0;
}

/** Số nguyên không bắt buộc: thiếu hay null là null. */
export function optionalInt(errors: Errors, body: Raw, field: string, min: number, max: number, problem: string): number | null {
  return body[field] === undefined || body[field] === null ? null : int(errors, body, field, min, max, problem);
}

/** Ngày yyyy-mm-dd có thật trên lịch. */
export const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
};

export function date(errors: Errors, body: Raw, field: string, required?: string): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) errors[field] = required;
    return null;
  }
  if (!isDate(value)) {
    errors[field] = 'Ngày không đúng, viết dạng năm-tháng-ngày';
    return null;
  }
  return value;
}

export function oneOf<T extends string>(errors: Errors, body: Raw, field: string, allowed: readonly T[], fallback?: T): T {
  const value = body[field];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  errors[field] = 'Giá trị không hợp lệ';
  return fallback ?? allowed[0]!;
}

export function uuid(errors: Errors, body: Raw, field: string, required?: string): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) errors[field] = required;
    return null;
  }
  if (typeof value !== 'string' || !UUID.test(value)) {
    errors[field] = 'Mã không hợp lệ';
    return null;
  }
  return value.toLowerCase();
}

export function check(errors: Errors): void {
  if (Object.keys(errors).length) throw invalid(errors);
}

/** Ngày hôm nay theo giờ Việt Nam, yyyy-mm-dd. */
export const todayVn = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** Ô CSV. Ô bắt đầu bằng =, +, -, @ bị Excel hiểu là công thức, nên thêm dấu nháy. */
export function cell(value: string | number | null): string {
  const text = String(value ?? '');
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}
