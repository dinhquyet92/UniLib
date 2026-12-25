import { accessToken } from '../../../../lib/auth';
import { forward } from '../../../../lib/forward';

type Context = { params: Promise<{ path: string[] }> };
const COURSE = /^courses\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Câu hỏi dài nhất 500 ký tự, thừa chỗ cho JSON. */
const MAX_BODY = 8 * 1024;

/**
 * Cầu nối tới /v1/assistant: thêm token, trình duyệt không bao giờ thấy nó. Chỉ nhận yêu cầu từ chính trang này:
 * đúng Origin và có header riêng mà trang khác không gửi được nếu không qua kiểm tra CORS.
 */
async function relay(request: Request, { params }: Context): Promise<Response> {
  const path = (await params).path.join('/');
  const known = request.method === 'POST' ? path === 'ask' || path === 'find' : COURSE.test(path);
  if (!known) return problem(404);
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host || request.headers.get('x-unilib') !== '1') return problem(403);
  if (Number(request.headers.get('content-length')) > MAX_BODY) return problem(413);
  const token = await accessToken();
  if (!token) return problem(401);
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY) return problem(413);
  try {
    const reply = await forward(host, `/v1/assistant/${path}`, { method: request.method, token, body });
    return new Response(new Uint8Array(reply.body), {
      status: reply.status,
      headers: { 'content-type': reply.contentType ?? 'application/json', 'cache-control': 'no-store' },
    });
  } catch (error) {
    console.error('Trợ lý AI không gọi được API:', (error as Error).message);
    return problem(502);
  }
}

export { relay as POST, relay as PUT };

const problem = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'no-store' } });
