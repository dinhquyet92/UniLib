import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BACK = /^\/vi\/tai-lieu\/[0-9a-f-]{36}(\/[\w-]*)?$/;
const CODES = ['already_pending', 'daily_limit', 'not_requestable'];

/** Biểu mẫu "Yêu cầu bản sao" ở trang tài liệu, không cần JavaScript. Mã truy cập ở lại phía máy chủ; chỉ nhận yêu cầu từ chính trang này. */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  const field = (name: string) => (typeof form?.get(name) === 'string' ? (form.get(name) as string) : '');
  const [objectId, path] = [field('id'), field('ve')];
  if (!UUID.test(objectId) || !BACK.test(path)) return new Response(null, { status: 400 });

  let outcome = 'error';
  const token = await accessToken();
  if (!token) outcome = 'login';
  else {
    try {
      // Kèm địa chỉ mạng thật của bạn đọc: có tài liệu chỉ hạn chế ở ngoài thư viện.
      const from = request.headers.get('x-forwarded-for');
      const { status, body } = await forward(host, '/v1/copy-requests', {
        method: 'POST', token, body: Buffer.from(JSON.stringify({ objectId, reason: field('ly-do') })), ...(from && { headers: { 'x-forwarded-for': from } }),
      });
      if (status < 300) outcome = 'ok';
      else if (status === 422) outcome = 'invalid';
      else if (status === 404) outcome = 'not_found';
      else if (status === 401 || status === 403) outcome = 'login';
      else {
        const { code } = JSON.parse(body.toString('utf8')) as { code?: string };
        if (code && CODES.includes(code)) outcome = code;
      }
    } catch (error) {
      console.error('Yêu cầu bản sao không gọi được API:', (error as Error).message);
    }
  }
  const back = new URL(path, origin);
  back.searchParams.set('ban-sao', outcome);
  back.hash = 'yeu-cau-ban-sao';
  return Response.redirect(back, 303);
}
