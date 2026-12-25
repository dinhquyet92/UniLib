import { forward } from '../../../../lib/api';
import { auth } from '../../../../lib/auth';

const MAX_BODY = 64 * 1024;
/** Riêng ảnh nhận diện (POST brand/images/{loại}) là tệp nhị phân, ảnh trang chủ tối đa 5 MB. */
const MAX_IMAGE = 5 * 1024 * 1024;

/**
 * Cầu nối tới phần cấu hình của API (v1/settings), như /api/bien-muc: thêm token, chỉ nhận yêu cầu ghi từ chính trang này.
 * Thân yêu cầu là JSON nhỏ, trừ khi tải ảnh nhận diện.
 */
async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const host = request.headers.get('host') ?? '';
  const { path } = await params;
  if (!path.every((part) => /^[\w.-]+$/.test(part) && part !== '..' && part !== '.')) return problem(404);
  const writing = request.method !== 'GET';
  if (writing) {
    const scheme = process.env.ALLOW_HTTP === '1' ? 'http' : 'https';
    if (request.headers.get('origin') !== `${scheme}://${host.toLowerCase()}` || request.headers.get('x-unilib') !== '1') return problem(403);
  }
  const session = await auth().session(host, request.headers.get('cookie'));
  if (!session) return problem(401);
  const image = request.method === 'POST' && path[0] === 'brand' && path[1] === 'images';
  const limit = image ? MAX_IMAGE : MAX_BODY;
  if (Number(request.headers.get('content-length')) > limit) return problem(413);
  const body = writing ? Buffer.from(await request.arrayBuffer()) : undefined;
  if (body && body.length > limit) return problem(413);
  const reply = await forward(host, `/v1/settings/${path.map(encodeURIComponent).join('/')}`, {
    method: request.method,
    token: session.accessToken,
    ...(body?.length && { body, contentType: image ? 'application/octet-stream' : 'application/json' }),
  });
  const headers = new Headers({ 'cache-control': 'no-store' });
  const type = reply.headers['content-type'];
  if (typeof type === 'string') headers.set('content-type', type);
  return new Response(new Uint8Array(reply.body), { status: reply.status, headers });
}
export { handle as DELETE, handle as GET, handle as POST, handle as PUT };

const problem = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'no-store' } });
