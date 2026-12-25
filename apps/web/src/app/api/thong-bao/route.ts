import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';

/**
 * Biểu mẫu "Thông báo qua email" của trang tài khoản gửi về đây. Mã truy cập ở lại phía máy chủ.
 * Chỉ nhận yêu cầu từ chính trang này.
 */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  if (!form) return new Response(null, { status: 400 });
  const back = new URL('/tai-khoan', origin);
  back.searchParams.set('thong-bao', await save(host, form));
  back.hash = 'thong-bao';
  return Response.redirect(back, 303);
}

async function save(host: string, form: FormData): Promise<string> {
  const token = await accessToken();
  if (!token) return 'dang-nhap';
  const choice = {
    email: form.has('email'),
    lang: form.get('ngon-ngu'),
    quiet: form.has('yen-lang') ? { from: form.get('tu'), to: form.get('den') } : null,
  };
  try {
    const { status } = await forward(host, '/v1/notifications/preference', { method: 'PUT', token, body: Buffer.from(JSON.stringify(choice)) });
    if (status < 300) return 'luu';
    if (status === 401 || status === 403) return 'dang-nhap';
    return status === 422 ? 'gio' : 'loi';
  } catch (error) {
    console.error('Không lưu được cách nhận thông báo:', (error as Error).message);
    return 'loi';
  }
}
