import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { ApiError, callApi } from './lib/api';
import { documentPath } from './lib/labels';

export const config = { matcher: '/handle/:prefix/:suffix' };

/**
 * Liên kết cố định của tài liệu, dạng DSpace dùng: LMS, bài trích dẫn và OAI-PMH đều trỏ tới đây.
 * Làm ở proxy vì trang của Next.js chỉ trả được 307 và 308. Handle lạ thì đi tiếp và gặp trang 404 của cổng.
 */
export async function proxy(request: NextRequest) {
  const host = request.headers.get('host') ?? '';
  try {
    const { id, title } = await callApi<{ id: string; title: string }>(host, `/v1/handles${request.nextUrl.pathname.slice('/handle'.length)}`);
    return NextResponse.redirect(`${process.env.ALLOW_HTTP === '1' ? 'http' : 'https'}://${host}${documentPath(id, title)}`, 301);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return NextResponse.next();
    throw error;
  }
}
