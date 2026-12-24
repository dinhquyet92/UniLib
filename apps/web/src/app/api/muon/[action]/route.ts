import { asMember } from '../../../../lib/circulation';

type Context = { params: Promise<{ action: string }> };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BACK = /^\/(tai-khoan|vi\/tai-lieu\/[0-9a-f-]{36}(\/[\w-]*)?)$/;

/**
 * Biểu mẫu thường (không cần JavaScript) của trang tài khoản và trang tài liệu gửi về đây. Mã truy cập ở lại
 * phía máy chủ. Chỉ nhận yêu cầu từ chính trang này, và chỉ quay về những trang đã biết.
 */
export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { action } = await params;
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  const field = (name: string) => (typeof form?.get(name) === 'string' ? (form!.get(name) as string) : '');
  const back = BACK.test(field('ve')) ? field('ve') : '/tai-khoan';
  const id = field('id');
  let outcome = 'error';
  try {
    if (action === 'gia-han' && UUID.test(id)) {
      const result = await asMember(`/v1/me/loans/${id}/renew`, {});
      outcome = result === 'ok' ? 'renewed' : result;
    } else if (action === 'huy' && UUID.test(id)) {
      const result = await asMember(`/v1/me/holds/${id}/cancel`, {});
      outcome = result === 'ok' ? 'cancelled' : result;
    } else if (action === 'dat-truoc' && UUID.test(id) && UUID.test(field('coSo'))) {
      const result = await asMember('/v1/me/holds', { instanceId: id, libraryId: field('coSo') });
      outcome = result === 'ok' ? 'held' : result;
    } else if (action === 'lich-su') {
      const keep = field('giu') === '1';
      const result = await asMember('/v1/me/circulation/history', { keep });
      outcome = result === 'ok' ? (keep ? 'history_on' : 'history_off') : result;
    } else return new Response(null, { status: 404 });
  } catch (error) {
    console.error('Mượn trả của bạn đọc không gọi được API:', (error as Error).message);
  }
  const url = new URL(back, origin);
  url.searchParams.set('ket-qua', outcome);
  if (back === '/tai-khoan') url.hash = 'muon-tra';
  return Response.redirect(url, 303);
}
