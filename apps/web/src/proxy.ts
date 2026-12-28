import { buildCsp, cspHeaderName, cspMode, newNonce, originsOf } from '@unilib/auth';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { ApiError, callApi } from './lib/api';
import { documentPath } from './lib/labels';

/** Mọi trang và đường dẫn, trừ tệp tĩnh. Phần /pdfjs/* có header riêng ở next.config. */
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|pdfjs/).*)'] };

const origins = new Map<string, { until: number; media: string[]; issuer: string[] }>();

/** Origin phát tệp và đăng nhập của đúng trường; lỗi thì không thêm gì (chế độ báo cáo không được làm hỏng trang). */
async function originsFor(host: string, forwardedFor: string | undefined) {
  const known = origins.get(host);
  if (known && known.until > Date.now()) return known;
  let found = { media: [] as string[], issuer: [] as string[] };
  try {
    found = originsOf(await callApi(host, '/v1/auth/config', { forwardedFor }));
  } catch {
    // trường chưa cấu hình đăng nhập hoặc API chưa sẵn sàng
  }
  const entry = { until: Date.now() + 60_000, ...found };
  if (origins.size > 500) origins.clear();
  origins.set(host, entry);
  return entry;
}

/**
 * Liên kết cố định của tài liệu, dạng DSpace dùng: LMS, bài trích dẫn và OAI-PMH đều trỏ tới đây.
 * Làm ở proxy vì trang của Next.js chỉ trả được 307 và 308. Handle lạ thì đi tiếp và gặp trang 404 của cổng.
 * Cũng đặt chính sách nội dung (CSP) có nonce cho mọi trang; mặc định chỉ báo cáo (CSP_MODE=report|enforce|off).
 */
export async function proxy(request: NextRequest) {
  const host = request.headers.get('host') ?? '';
  if (request.nextUrl.pathname.startsWith('/handle/')) {
    try {
      const { id, title } = await callApi<{ id: string; title: string }>(host, `/v1/handles${request.nextUrl.pathname.slice('/handle'.length)}`, { forwardedFor: request.headers.get('x-forwarded-for') ?? undefined });
      return NextResponse.redirect(`${process.env.ALLOW_HTTP === '1' ? 'http' : 'https'}://${host}${documentPath(id, title)}`, 301);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }

  const name = cspHeaderName(cspMode(process.env.CSP_MODE));
  if (!name) return NextResponse.next();
  const nonce = newNonce();
  const { media, issuer } = await originsFor(host, request.headers.get('x-forwarded-for') ?? undefined);
  const value = buildCsp({ nonce, media, issuer, dev: process.env.NODE_ENV !== 'production' });
  // Next.js đọc nonce từ header của yêu cầu để gắn vào thẻ script của chính nó.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(name, value);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(name, value);
  return response;
}
