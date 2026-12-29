import { invalid, normalizeIsbn } from '../catalog/public.js';
import { normalizeIssn } from '../catalog/public/lookup.js';

export type Raw = Record<string, unknown>;
export type Errors = Record<string, string>;

export const KINDS = ['book', 'journal', 'database', 'other'] as const;
export type Kind = (typeof KINDS)[number];

/** Một dòng: chuẩn hoá NFC, ký tự điều khiển và khoảng trắng liền nhau thành một dấu cách. */
const oneLine = (value: string) => value.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim();

/** Chữ một dòng, trống là null. Dài quá thì báo lỗi ở ô đó (khác `reason`, chỉ cắt). */
export function line(errors: Errors, body: Raw, field: string, max: number, required?: string): string | null {
  const value = body[field];
  if (value !== undefined && value !== null && typeof value !== 'string') errors[field] = 'Nội dung không hợp lệ';
  const result = typeof value === 'string' ? oneLine(value) : '';
  if (result.length > max) errors[field] = `Dài quá ${max} ký tự`;
  else if (!result && required) errors[field] = required;
  return result || null;
}

export const REASON_MAX = 500;

/**
 * Lời bạn đọc viết: giữ xuống dòng, bỏ mọi ký tự điều khiển khác (kể cả ký tự ẩn che mắt người đọc), rồi cắt còn 500 ký tự.
 * Cắt chứ không từ chối: bạn đọc dán đoạn dài vẫn gửi được.
 */
export function reasonOf(errors: Errors, body: Raw): string | null {
  const value = body.reason;
  if (value !== undefined && value !== null && typeof value !== 'string') errors.reason = 'Nội dung không hợp lệ';
  if (typeof value !== 'string') return null;
  const cleaned = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\P{C}\n]/gu, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return [...cleaned].slice(0, REASON_MAX).join('').trim() || null;
}

/** ISBN-13 hay ISSN đã chuẩn hoá. Sách chỉ nhận ISBN, tạp chí chỉ nhận ISSN, loại khác nhận cả hai. */
export function identifierOf(errors: Errors, body: Raw, kind: Kind | null): { value: string | null; scheme: 'isbn' | 'issn' | null } {
  const raw = line(errors, body, 'identifier', 30);
  if (!raw) return { value: null, scheme: null };
  const isbn = kind === 'journal' ? null : normalizeIsbn(raw);
  if (isbn) return { value: isbn, scheme: 'isbn' };
  const issn = kind === 'book' ? null : normalizeIssn(raw);
  if (issn) return { value: issn, scheme: 'issn' };
  errors.identifier = kind === 'book' ? 'Không phải ISBN đúng: kiểm tra lại từng chữ số'
    : kind === 'journal' ? 'Không phải ISSN đúng: kiểm tra lại từng chữ số' : 'Không phải ISBN hay ISSN đúng: kiểm tra lại từng chữ số';
  return { value: null, scheme: null };
}

export function url(errors: Errors, body: Raw): string | null {
  const value = line(errors, body, 'url', 500);
  if (!value) return null;
  if (!URL.canParse(value) || !/^https?:$/.test(new URL(value).protocol)) errors.url = 'Địa chỉ phải bắt đầu bằng http:// hoặc https://';
  return value;
}

export function year(errors: Errors, body: Raw): number | null {
  const value = body.publishedYear;
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : value;
  if (typeof number === 'number' && Number.isInteger(number) && number >= 1000 && number <= 2200) return number;
  errors.publishedYear = 'Năm gồm bốn chữ số';
  return null;
}

export function check(errors: Errors): void {
  if (Object.keys(errors).length) throw invalid(errors);
}
