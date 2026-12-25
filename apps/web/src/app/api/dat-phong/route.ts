import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Biểu mẫu đặt và huỷ phòng. Mã truy cập ở lại phía máy chủ; chỉ nhận yêu cầu từ chính trang này. */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  const field = (name: string) => (typeof form?.get(name) === 'string' ? (form.get(name) as string) : '');
  const action = field('viec');
  const id = field('id');
  if ((action !== 'dat' && action !== 'huy') || !UUID.test(id)) return new Response(null, { status: 400 });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(field('ngay')) ? field('ngay') : '';

  let outcome = 'loi';
  const token = await accessToken();
  if (!token) outcome = 'dang-nhap';
  else {
    try {
      const { status } = await forward(host, action === 'dat' ? `/v1/rooms/${id}/bookings` : `/v1/rooms/bookings/${id}/cancel`, {
        method: 'POST', token,
        ...(action === 'dat' && { body: Buffer.from(JSON.stringify({ date, from: field('tu'), to: field('den') })) }),
      });
      if (status < 300) outcome = action;
      else if (status === 409) outcome = 'trung';
      else if (status === 422) outcome = 'gio';
      else if (status === 404) outcome = 'khong-con';
      else if (status === 401 || status === 403) outcome = 'dang-nhap';
    } catch (error) {
      console.error('Đặt phòng không gọi được API:', (error as Error).message);
    }
  }
  // Đặt không được thì ở lại trang đặt để chọn giờ khác; còn lại về trang tài khoản.
  const stay = action === 'dat' && outcome !== 'dat';
  const back = new URL(stay ? '/phong' : '/tai-khoan', origin);
  back.searchParams.set('phong', outcome);
  if (stay && date) back.searchParams.set('ngay', date);
  if (!stay) back.hash = 'phong';
  return Response.redirect(back, 303);
}
