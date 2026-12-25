import { forward } from '../../../lib/api';

/** Biểu tượng trình duyệt của trường, lấy từ API theo tên miền. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return new Response(null, { status: 404 });
  const reply = await forward(request.headers.get('host') ?? '', `/v1/brand/images/${id}`);
  if (reply.status !== 200) return new Response(null, { status: reply.status === 404 ? 404 : 502 });
  const type = reply.headers['content-type'];
  return new Response(new Uint8Array(reply.body), {
    headers: { 'content-type': typeof type === 'string' ? type : 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
}
