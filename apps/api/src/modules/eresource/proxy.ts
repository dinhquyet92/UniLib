/**
 * Truy cập ngoài khuôn viên: mở cơ sở dữ liệu qua proxy của trường (docs/dac-ta/ill-nhan-authority.md, mục 3.4.5 và 7).
 * Máy chủ chỉ chuyển hướng, không gọi tới proxy hay nhà cung cấp, nên không có SSRF phía máy chủ; nguy cơ là chuyển hướng mở,
 * nên đích chỉ lấy từ URL lưu trong CSDL và qua các lớp kiểm ở `targetOf`. Dạng `<tiền tố>?url=<đích>` của EZproxy là hiểu biết chung, chưa đọc tài liệu OCLC.
 */
import { isIP } from 'node:net';
import { isPublicAddress } from '../../outbound/safe-get.js';

export class OpenError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
const refuse = (code: string, message: string): never => {
  throw new OpenError(code, message);
};

export const MODES = ['open', 'proxy', 'campus'] as const;
export type Mode = (typeof MODES)[number];

// Khoảng trắng, ký tự điều khiển (C0, DEL, C1) và các ký tự định dạng không nhìn thấy.
const BAD_CHARS = /[\s\p{Cc}\p{Cf}\u2028\u2029]/u;
// %00 đến %1f và %7f: xuống dòng, tách header... (%80 đến %9f là byte của UTF-8 nhiều byte nên không cấm).
const BAD_ESCAPE = /%(?:[01][0-9a-f]|7f)/i;
// Phần "authority" không có user:pass@ hay dấu gạch ngược; `//evil` hay `/\evil` không qua được vì bắt buộc bắt đầu bằng http(s)://.
const AUTHORITY = /^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i;
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Tên miền đã khai: chữ thường, punycode, có dấu chấm, không phải IP. null nếu không hợp lệ. */
export function normaliseDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || BAD_CHARS.test(text) || /[/\\@:?#%]/.test(text)) return null;
  try {
    const host = new URL(`https://${text}`).hostname;
    return host.length <= 253 && DOMAIN.test(host) && !isIP(host) ? host : null;
  } catch {
    return null;
  }
}

/** Tiền tố đăng nhập proxy: https, không user:pass@, không ? hay #, không ký tự điều khiển; IP thì phải công khai. Trả về dạng chuẩn hoá. */
export function normalisePrefix(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 300 || BAD_CHARS.test(text) || /[?#\\]/.test(text) || BAD_ESCAPE.test(text) || !AUTHORITY.test(text) || !/^https:/i.test(text)) return null;
  try {
    const url = new URL(text);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || !host || url.search || url.hash) return null;
    if (isIP(host) && !isPublicAddress(host)) return null; // tên miền nội bộ của trường thì được, IP nội bộ thì không
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Kiểm URL lưu trong CSDL trước khi chuyển bạn đọc tới đó. Ném OpenError nếu có gì lạ; trả về URL đã chuẩn hoá bằng `new URL`.
 * Không bao giờ nhận URL từ yêu cầu của người dùng.
 */
export function targetOf(stored: unknown, domains: readonly string[]): URL {
  if (typeof stored !== 'string' || !stored) return refuse('no_url', 'Cơ sở dữ liệu này chưa có địa chỉ truy cập');
  if (stored.length > 500 || BAD_CHARS.test(stored) || stored.includes('\\') || BAD_ESCAPE.test(stored) || !AUTHORITY.test(stored)) {
    return refuse('bad_url', 'Địa chỉ truy cập của cơ sở dữ liệu không hợp lệ');
  }
  let url: URL;
  try {
    url = new URL(stored);
  } catch {
    return refuse('bad_url', 'Địa chỉ truy cập của cơ sở dữ liệu không hợp lệ');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname) {
    return refuse('bad_url', 'Địa chỉ truy cập của cơ sở dữ liệu không hợp lệ');
  }
  const host = url.hostname; // new URL đã đổi sang chữ thường và punycode
  if (!domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return refuse('domain_not_allowed', 'Tên miền của cơ sở dữ liệu chưa được khai ở mục Truy cập ngoài');
  }
  return url;
}

/** Địa chỉ cuối cùng bạn đọc được chuyển tới. `encodeURIComponent` đúng một lần trên đích đã chuẩn hoá. */
export function locationFor(mode: Mode, target: URL, prefix: string | null): string {
  if (mode === 'open') return target.href;
  const base = normalisePrefix(prefix);
  if (!base) return refuse('proxy_config', 'Tiền tố proxy chưa hợp lệ');
  const location = `${base}?url=${encodeURIComponent(target.href)}`;
  // Kiểm lại thành phẩm: vẫn ở đúng máy chủ proxy, và tham số url giải mã ra đúng đích.
  const check = new URL(location);
  if (check.origin !== new URL(base).origin || check.hash || [...check.searchParams.keys()].join() !== 'url' || check.searchParams.get('url') !== target.href) {
    return refuse('proxy_config', 'Không dựng được địa chỉ proxy an toàn');
  }
  return location;
}
