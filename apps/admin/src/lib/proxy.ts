import { forward } from './api';
import { auth } from './auth';

const MAX_BODY = 10 * 1024 * 1024;

type Handler = (request: Request, context: { params: Promise<{ path: string[] }> }) => Promise<Response>;

/**
 * Cầu nối từ trình duyệt tới một phần của API (prefix, ví dụ '/v1/cataloging/'): thêm token, trình duyệt không bao giờ thấy nó.
 * Yêu cầu ghi phải đến từ chính trang này: đúng Origin và có header riêng mà trang khác không gửi được
 * nếu không qua kiểm tra CORS.
 */
export const proxyTo = (prefix: string): Handler => async (request, { params }) => {
  const host = request.headers.get('host') ?? '';
  const { path } = await params;
  if (!path.every((part) => /^[\w-]+$/.test(part))) return problem(404);
  const writing = request.method !== 'GET';
  if (writing) {
    const scheme = process.env.ALLOW_HTTP === '1' ? 'http' : 'https';
    if (request.headers.get('origin') !== `${scheme}://${host.toLowerCase()}` || request.headers.get('x-unilib') !== '1') return problem(403);
    if (Number(request.headers.get('content-length')) > MAX_BODY) return problem(413);
  }
  const session = await auth().session(host, request.headers.get('cookie'));
  if (!session) return problem(401);

  const body = writing ? await read(request) : undefined;
  if (body === null) return problem(413);
  const reply = await forward(host, `${prefix}${path.join('/')}${new URL(request.url).search}`, {
    method: request.method,
    token: session.accessToken,
    ...(request.headers.get('if-match') && { ifMatch: request.headers.get('if-match') as string }),
    ...(body?.length && { body, contentType: request.headers.get('content-type') ?? 'application/json' }),
  });
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of ['content-type', 'content-disposition', 'retry-after', 'etag']) {
    const value = reply.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  return new Response(new Uint8Array(reply.body), { status: reply.status, headers });
};

/** Đọc thân yêu cầu có trần, kể cả khi bên gửi không báo trước độ dài. */
async function read(request: Request): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const problem = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'no-store' } });
