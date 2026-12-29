import 'server-only';
import { createHash } from 'node:crypto';
import { ApiError, callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';

/** https://<tên miền cổng bạn đọc>: sitemap và feed chỉ được trỏ về chính host này. */
export async function origin(): Promise<string> {
  return `${process.env.ALLOW_HTTP === '1' ? 'http' : 'https'}://${await currentHost()}`;
}

/** null: API trả 404. API không trả lời được thì ném lỗi, route trả 503 (Scholar coi 5xx là lỗi tạm). */
export async function fromApi<T>(path: string): Promise<T | null> {
  try {
    return await callApi<T>(await currentHost(), path);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** Trả văn bản kèm ETag; If-None-Match khớp thì 304 không thân. */
export function textResponse(request: Request, body: string, type: string, maxAge: number): Response {
  const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
  const headers = { 'content-type': type, 'cache-control': `public, max-age=${maxAge}`, etag };
  const sent = request.headers.get('if-none-match');
  if (sent?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { headers });
}

export const unavailable = () => new Response('Tạm gián đoạn, thử lại sau.', { status: 503, headers: { 'retry-after': '60', 'content-type': 'text/plain; charset=utf-8' } });
export const missing = () => new Response('Không có.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
