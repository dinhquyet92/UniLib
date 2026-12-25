import { forward } from '../../../lib/forward';

/** Logo, biểu tượng, ảnh trang chủ: lấy từ API theo tên miền rồi phát từ chính cổng này. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return new Response(null, { status: 404 });
  const reply = await forward(request.headers.get('host') ?? '', `/v1/brand/images/${id}`, { method: 'GET' });
  if (reply.status !== 200) return new Response(null, { status: reply.status === 404 ? 404 : 502 });
  return new Response(new Uint8Array(reply.body), {
    headers: { 'content-type': reply.contentType ?? 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
}
