import { ConflictException } from '@nestjs/common';
import { sql } from '../../database/sql.js';
import type { Tx } from '../../database/database.js';
import { actorOf, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';

export { actorOf, invalid };
export const FEATURE = 'acquisitions'; // module acquisition khai cờ và vai trò
export const ROLE = 'acquisitions';
export const MAX_MONEY = 1e12;

export type Raw = Record<string, unknown>;
export type Errors = Record<string, string>;

export const refuse = (code: string, message: string, more: object = {}) => new ConflictException({ code, message, ...more });
export const money = (value: number) => `${value.toLocaleString('vi')} đ`;

export async function requireOn(features: Features): Promise<void> {
  if (!(await features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng mua bổ sung đang tắt. Quản trị trường bật ở mục Tính năng.');
}

/** Chữ một dòng, trống là null. Bắt buộc thì truyền `required`. */
export function text(errors: Errors, body: Raw, field: string, max: number, required?: string, key = field): string | null {
  const value = body[field];
  if (value !== undefined && value !== null && typeof value !== 'string') errors[key] = 'Nội dung không hợp lệ';
  const result = typeof value === 'string' ? value.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim() : '';
  if (result.length > max) errors[key] = `Dài quá ${max} ký tự`;
  else if (!result && required) errors[key] ??= required;
  return result || null;
}

export function code(errors: Errors, body: Raw, field = 'code'): string {
  const value = text(errors, body, field, 30, 'Hãy nhập mã') ?? '';
  if (value && !/^[A-Za-z0-9._-]{1,30}$/.test(value)) errors[field] ??= 'Mã chỉ gồm chữ không dấu, số, dấu chấm, gạch ngang, gạch dưới';
  return value;
}

export function integer(errors: Errors, body: Raw, field: string, min: number, max: number, problem: string, key = field): number {
  const value = body[field];
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) return value;
  errors[key] = problem;
  return 0;
}

/** Một trong các giá trị; không gửi thì lấy giá trị đầu. */
export function choice<const T extends string>(errors: Errors, body: Raw, field: string, values: readonly [T, ...T[]]): T {
  const value = body[field] ?? values[0];
  if (values.includes(value as T)) return value as T;
  errors[field] = 'Lựa chọn không hợp lệ';
  return values[0];
}

/** Ngày dạng yyyy-mm-dd có thật. Trống là null, bắt buộc thì truyền `required`. */
export function date(errors: Errors, body: Raw, field: string, required?: string): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) errors[field] = required;
    return null;
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)) return value;
  }
  errors[field] = 'Ngày không hợp lệ';
  return null;
}

export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export function uuid(errors: Errors, body: Raw, field: string, required?: string, key = field): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) errors[key] = required;
    return null;
  }
  if (isUuid(value)) return value.toLowerCase();
  errors[key] = 'Lựa chọn không hợp lệ';
  return null;
}

export function check(errors: Errors): void {
  if (Object.keys(errors).length) throw invalid(errors);
}

export const yearIn = (value: unknown): number | null => {
  const year = Number(value);
  return Number.isInteger(year) && year >= 2000 && year <= 2200 ? year : null;
};

/**
 * Khoá dòng năm tài chính: mọi thay đổi quỹ, gán quỹ và hoá đơn của một năm xếp hàng ở đây, nên người sau thấy số của
 * người trước, và không ai ghi thêm trong lúc năm đang đóng. Thứ tự khoá chung: hoá đơn, đề nghị, năm, quỹ.
 * `open`: năm phải đang mở; `writable`: chỉ cần chưa đóng (chuẩn bị quỹ cho năm sau).
 */
export async function lockYear(tx: Tx, year: number, need: 'open' | 'writable'): Promise<void> {
  const [row] = await tx.query<{ status: string }>(sql`SELECT status FROM acquisition.fiscal_year WHERE year = ${year} FOR NO KEY UPDATE`);
  if (!row) throw invalid({ fiscalYear: `Chưa khai năm tài chính ${year}` });
  if (row.status === 'closed') throw refuse('year_closed', `Năm tài chính ${year} đã đóng.`);
  if (need === 'open' && row.status !== 'open') throw refuse('year_closed', `Năm tài chính ${year} chưa mở.`);
}
