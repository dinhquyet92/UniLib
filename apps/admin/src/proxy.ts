import { buildCsp, cspHeaderName, cspMode, newNonce, originsOf } from '@unilib/auth';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { callApi } from './lib/api';

/** Mọi trang và đường dẫn, trừ tệp tĩnh (sw.js của quầy mất mạng nằm ngoài vì là tệp tĩnh). */
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|sw.js).*)'] };

const origins = new Map<string, { until: number; media: string[]; issuer: string[] }>();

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

/** Chính sách nội dung (CSP) có nonce cho mọi trang quản trị; mặc định chỉ báo cáo (CSP_MODE=report|enforce|off). */
export async function proxy(request: NextRequest) {
  const name = cspHeaderName(cspMode(process.env.CSP_MODE));
  if (!name) return NextResponse.next();
  const nonce = newNonce();
  const { media, issuer } = await originsFor(request.headers.get('host') ?? '', request.headers.get('x-forwarded-for') ?? undefined);
  const value = buildCsp({ nonce, media, issuer, dev: process.env.NODE_ENV !== 'production' });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(name, value);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(name, value);
  return response;
}
