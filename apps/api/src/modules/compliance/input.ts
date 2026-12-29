import { ConflictException } from '@nestjs/common';
import { today } from '../access/public.js';
import { invalid } from '../catalog/public.js';

export { invalid };
export type Raw = Readonly<Record<string, unknown>>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** Ngày có thật, dạng yyyy-mm-dd. */
export const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value) && value >= '1900-01-01' && value <= '2200-12-31';
};

/** Năm báo cáo: từ 2000 tới năm nay (giờ Việt Nam). Thiếu thì là năm nay. */
export function yearOf(value: unknown): number {
  const now = Number(today().slice(0, 4));
  const year = value === undefined || value === '' ? now : Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > now) throw invalid({ year: `Chọn năm từ 2000 đến ${now}` });
  return year;
}

/** Chữ một dòng hay nhiều dòng đã cắt khoảng trắng; null khi trống. */
export const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Người khác vừa sửa: trả bản mới để màn hình hiện lại. */
export const stale = (current: unknown) => new ConflictException({ code: 'conflict', message: 'Người khác vừa sửa mục này. Hãy xem lại bản mới rồi làm lại.', current });
