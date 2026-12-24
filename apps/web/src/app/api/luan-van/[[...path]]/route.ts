import { auth } from '../../../../lib/auth';
import { forward } from '../../../../lib/forward';

/** Mỗi phần tệp 8 MB, cộng phần đầu yêu cầu. */
const MAX_BODY = 9 * 1024 * 1024;

/**
 * Cầu nối từ trang nộp luận văn tới API (docs/13): thêm mã truy cập, trình duyệt không bao giờ thấy nó.
 * Yêu cầu ghi phải đến từ chính cổng này: đúng Origin và có header riêng mà trang khác không gửi được nếu không qua CORS.
 */
async function handle(request: Request, { params }: { params: Promise<{ path?: string[] }> }): Promise<Response> {
  const host = request.headers.get('host') ?? '';
  const { path = [] } = await params;
  if (!path.every((part) => /^[\w-]+$/.test(part))) return problem(404);
  const writing = request.method !== 'GET';
  if (writing) {
    const scheme = process.env.ALLOW_HTTP === '1' ? 'http' : 'https';
    if (request.headers.get('origin') !== `${scheme}://${host.toLowerCase()}` || request.headers.get('x-unilib') !== '1') return problem(403);
    if (Number(request.headers.get('content-length')) > MAX_BODY) return problem(413);
  }
  let session;
  try {
    session = await auth().session(host, request.headers.get('cookie'));
  } catch {
    return problem(503);
  }
  if (!session) return problem(401);
  const body = writing ? await read(request) : undefined;
  if (body === null) return problem(413);
  try {
    const reply = await forward(host, `/v1/submissions${path.map((part) => `/${part}`).join('')}`, {
      method: request.method, token: session.accessToken,
      ...(body?.length && { body, contentType: request.headers.get('content-type') ?? 'application/json' }),
    });
    return new Response(new Uint8Array(reply.body), {
      status: reply.status,
      headers: { 'cache-control': 'private, no-store', 'content-type': reply.contentType ?? 'application/json' },
    });
  } catch (error) {
    console.error('Trang nộp luận văn không gọi được API:', (error as Error).message);
    return problem(502);
  }
}
export { handle as GET, handle as POST, handle as PUT };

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

const problem = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'private, no-store' } });
