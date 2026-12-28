import type { DomainApp } from '../tenancy/platform-directory.js';

export const SLUG = /^[a-z][a-z0-9]{1,20}$/;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const HANDLE = /^[0-9]+(\.[0-9]+)*$/;

export class UsageError extends Error {}

export function checkSlug(slug: string | undefined): string {
  if (!slug || !SLUG.test(slug)) throw new UsageError('--truong phải là chữ thường và số, bắt đầu bằng chữ, dài 2 đến 21 ký tự (không đổi được sau này)');
  return slug;
}

export function checkHost(host: string | undefined): string {
  const lower = host?.toLowerCase();
  if (!lower || !HOST.test(lower) || lower.length > 200) throw new UsageError('--ten-mien phải là tên miền, ví dụ lib.truong.edu.vn');
  return lower;
}

export function checkHandlePrefix(prefix: string | undefined): string | null {
  if (!prefix) return null;
  if (!HANDLE.test(prefix)) throw new UsageError('--tien-to-handle có dạng 20.500.12345 (số, cách nhau bằng dấu chấm)');
  return prefix;
}

/** Bốn tên miền của một trường (docs/08 mục 8.2): cổng bạn đọc, thủ thư, media, kho cho LMS. */
export function domainsFor(base: string): { domain: string; app: DomainApp; primary: boolean }[] {
  return [
    { domain: base, app: 'web', primary: true },
    { domain: `admin.${base}`, app: 'admin', primary: true },
    { domain: `media.${base}`, app: 'media', primary: true },
    { domain: `kho.${base}`, app: 'repo', primary: true },
  ];
}
