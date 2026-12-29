import { auth } from '../../../../lib/auth';
import { forward } from '../../../../lib/forward';

const MAX_BODY = 32 * 1024;

/**
 * Cầu nối từ trang đề nghị mua tới API: thêm mã truy cập, trình duyệt không thấy nó. Yêu cầu ghi phải đến từ chính cổng này
 * (đúng Origin và header riêng).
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
  const body = writing ? Buffer.from(await request.arrayBuffer()) : undefined;
  if (body && body.length > MAX_BODY) return problem(413);
  try {
    const search = request.method === 'GET' ? new URL(request.url).search : '';
    const reply = await forward(host, `/v1/suggestions${path.map((part) => `/${part}`).join('')}${search}`, {
      method: request.method, token: session.accessToken,
      ...(body?.length && { body, contentType: 'application/json' }),
    });
    return new Response(new Uint8Array(reply.body), {
      status: reply.status,
      headers: { 'cache-control': 'private, no-store', 'content-type': reply.contentType ?? 'application/json' },
    });
  } catch (error) {
    console.error('Trang đề nghị mua không gọi được API:', (error as Error).message);
    return problem(502);
  }
}
export { handle as GET, handle as POST };

const problem = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'private, no-store' } });
