import { accessToken } from '../../../../lib/auth';
import { forward } from '../../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BODY = 32 * 1024;

/** Khung ghi chú của trình đọc gọi vào đây (JSON); mã truy cập ở lại phía máy chủ. */
async function relay(request: Request, method: 'GET' | 'POST' | 'DELETE', path: string, body?: Buffer): Promise<Response> {
  const host = request.headers.get('host') ?? '';
  const token = await accessToken();
  if (!token) return Response.json({}, { status: 401 });
  const reply = await forward(host, path, { method, token, ...(body && { body }) });
  return new Response(new Uint8Array(reply.body), {
    status: reply.status,
    headers: { 'content-type': reply.contentType ?? 'application/json', 'cache-control': 'no-store' },
  });
}

/** Ghi và xoá chỉ nhận từ chính trang này. */
const foreign = (request: Request) => {
  const origin = request.headers.get('origin');
  return !origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host');
};

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get('objectId') ?? '';
  return UUID.test(id) ? relay(request, 'GET', `/v1/notes?objectId=${id}`) : new Response(null, { status: 400 });
}

export async function POST(request: Request): Promise<Response> {
  if (foreign(request)) return new Response(null, { status: 403 });
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY) return new Response(null, { status: 413 });
  return relay(request, 'POST', '/v1/notes', body);
}

export async function DELETE(request: Request): Promise<Response> {
  if (foreign(request)) return new Response(null, { status: 403 });
  const id = new URL(request.url).searchParams.get('id') ?? '';
  return UUID.test(id) ? relay(request, 'DELETE', `/v1/notes/${id}`) : new Response(null, { status: 400 });
}
