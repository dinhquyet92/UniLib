/**
 * Chính sách nội dung (CSP) cho web và admin (docs/dac-ta/api-cong-khai.md, mục 3.8).
 * Chỉ dùng Web Crypto để chạy được ở proxy.ts của Next.js.
 */

export type CspMode = 'off' | 'report' | 'enforce';

/** CSP_MODE: report (mặc định) chỉ báo vi phạm; enforce chặn; off tắt hẳn để lùi lại khi có sự cố. */
export function cspMode(raw: string | undefined): CspMode {
  return raw === 'enforce' || raw === 'off' ? raw : 'report';
}

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export interface CspOptions {
  readonly nonce: string;
  /** Origin của tên miền phát tệp *của đúng trường này* (connect, frame, form). */
  readonly media?: readonly string[];
  /** Origin của WSO2: đăng xuất là form POST rồi chuyển sang đó. */
  readonly issuer?: readonly string[];
  /** Next.js ở chế độ dev cần eval. */
  readonly dev?: boolean;
}

export function buildCsp({ nonce, media = [], issuer = [], dev = false }: CspOptions): string {
  const list = (...parts: readonly (readonly string[])[]) => parts.flat().join(' ');
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src-elem 'self' 'nonce-${nonce}'`,
    // Nhận diện trường và trình đọc đặt màu, cỡ bằng thuộc tính style; chỉ cho thuộc tính, không cho thẻ <style>.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data: blob:",
    "worker-src 'self'",
    `connect-src ${list(["'self'"], media)}`,
    `frame-src ${list(["'self'"], media)}`,
    `form-action ${list(["'self'"], media, issuer)}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const origin = (value: string | null | undefined): string[] => {
  try {
    return value ? [new URL(value).origin] : [];
  } catch {
    return [];
  }
};

/** Lấy origin từ câu trả lời của GET /v1/auth/config. */
export function originsOf(config: { issuer?: string; origins?: { media?: string | null } }): { media: string[]; issuer: string[] } {
  return { media: origin(config.origins?.media), issuer: origin(config.issuer) };
}

/** Tên header theo chế độ; null khi tắt. */
export function cspHeaderName(mode: CspMode): string | null {
  return mode === 'off' ? null : mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
}
