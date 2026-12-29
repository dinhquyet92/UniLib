import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Biểu mẫu "Liên thư viện của tôi": gửi và huỷ. Mã truy cập ở lại phía máy chủ; chỉ nhận yêu cầu từ chính trang này. */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  const field = (name: string) => (typeof form?.get(name) === 'string' ? (form.get(name) as string) : '');
  const action = field('viec');
  if (!(action === 'gui' && UUID.test(field('khoa'))) && !(action === 'huy' && UUID.test(field('id')))) return new Response(null, { status: 400 });

  let outcome = 'loi';
  const token = await accessToken();
  if (!token) outcome = 'dang-nhap';
  else {
    try {
      const asked = { kind: field('loai'), title: field('nhan-de'), author: field('tac-gia'), note: field('ghi-chu'), requestKey: field('khoa') };
      const { status, body } = await forward(host, action === 'gui' ? '/v1/me/ill/requests' : `/v1/me/ill/requests/${field('id')}/cancel`, {
        method: 'POST', token, body: Buffer.from(JSON.stringify(action === 'gui' ? asked : {})),
      });
      if (status < 300) outcome = action;
      else if (status === 409) outcome = (JSON.parse(body.toString('utf8')) as { code?: string }).code === 'open_limit' ? 'qua-han-muc' : 'da-doi';
      else if (status === 422) outcome = 'sai';
      else if (status === 404) outcome = 'khong-con';
      else if (status === 401 || status === 403) outcome = 'dang-nhap';
    } catch (error) {
      console.error('Liên thư viện không gọi được API:', (error as Error).message);
    }
  }
  const back = new URL('/tai-khoan', origin);
  back.searchParams.set('ill', outcome);
  back.hash = 'lien-thu-vien';
  return Response.redirect(back, 303);
}
