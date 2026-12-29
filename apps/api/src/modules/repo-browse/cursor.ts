import { BadRequestException } from '@nestjs/common';

/** Con trỏ phân trang: mảng ngắn các chuỗi, số hoặc null, mã hoá base64url. Giải mã phải kiểm kỹ vì do bên ngoài gửi. */
export type Cursor = readonly (string | number | null)[];

export const encode = (cursor: Cursor | string): string => Buffer.from(JSON.stringify(typeof cursor === 'string' ? [cursor] : cursor)).toString('base64url');

const MAX_LENGTH = 600;

/** Mỗi phần tử khớp một kiểu trong `shape`: 's' chuỗi, 'u' mã UUID, 'y' năm hoặc null. Sai thì 400. */
export function decode(raw: string | undefined, shape: readonly ('s' | 'u' | 'y')[]): Cursor | null {
  if (raw === undefined || raw === '') return null;
  const bad = () => new BadRequestException({ code: 'bad_cursor', message: 'Con trỏ trang không đúng' });
  if (raw.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) throw bad();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw bad();
  }
  if (!Array.isArray(value) || value.length !== shape.length) throw bad();
  const ok = shape.every((kind, i) => {
    const item: unknown = value[i];
    if (kind === 'y') return item === null || (Number.isInteger(item) && (item as number) >= 1000 && (item as number) <= 2200);
    if (typeof item !== 'string') return false;
    return kind === 's' ? item.length <= 400 : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(item);
  });
  if (!ok) throw bad();
  return value as Cursor;
}
