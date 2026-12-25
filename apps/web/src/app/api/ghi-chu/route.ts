import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BACK = /^\/vi\/tai-lieu\/[0-9a-f-]{36}(\/[\w-]*)?$/;
const DEFAULT_SHELF = 'Tủ sách của tôi';

/** Biểu mẫu ghi chú và tủ sách. Mã truy cập ở lại phía máy chủ; chỉ nhận yêu cầu từ chính trang này. */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  const field = (name: string) => (typeof form?.get(name) === 'string' ? (form.get(name) as string) : '');
  const action = field('viec');
  const id = field('id');
  const item = field('tai-lieu');

  const token = await accessToken();
  const call = (method: string, path: string, body?: object) =>
    forward(host, path, { method, token: token!, ...(body && { body: Buffer.from(JSON.stringify(body)) }) });
  const run = async () => {
    if (action === 'tao-tu') return call('POST', '/v1/shelves', { name: field('ten') });
    if (action === 'luu' && UUID.test(item)) {
      let shelf = id;
      if (!shelf) {
        const made = await call('POST', '/v1/shelves', { name: DEFAULT_SHELF });
        if (made.status >= 300) return made;
        shelf = (JSON.parse(made.body.toString('utf8')) as { id: string }).id;
      }
      return UUID.test(shelf) ? call('POST', `/v1/shelves/${shelf}/items`, { instanceId: item }) : null;
    }
    if (!UUID.test(id)) return null;
    if (action === 'xoa-tu') return call('DELETE', `/v1/shelves/${id}`);
    if (action === 'bo' && UUID.test(item)) return call('DELETE', `/v1/shelves/${id}/items/${item}`);
    if (action === 'sua') return call('PUT', `/v1/notes/${id}`, { body: field('noi-dung'), sectionId: field('lop') || null });
    if (action === 'xoa') return call('DELETE', `/v1/notes/${id}`);
    return null;
  };

  let outcome = 'loi';
  if (!token) outcome = 'dang-nhap';
  else {
    try {
      const reply = await run();
      if (!reply) return new Response(null, { status: 400 });
      const { status } = reply;
      if (status < 300) outcome = action === 'xoa' || action === 'xoa-tu' || action === 'bo' ? 'xoa' : 'luu';
      else if (status === 422) outcome = 'sai';
      else if (status === 409) outcome = 'day';
      else if (status === 404) outcome = 'khong-con';
      else if (status === 401 || status === 403) outcome = 'dang-nhap';
    } catch (error) {
      console.error('Ghi chú, tủ sách không gọi được API:', (error as Error).message);
    }
  }
  const page = BACK.test(field('ve')) ? field('ve') : null;
  const back = new URL(page ?? '/tai-khoan', origin);
  back.searchParams.set(page ? 'tu-sach' : 'ghi-chu', outcome);
  if (!page) back.hash = action === 'sua' || action === 'xoa' ? 'ghi-chu' : 'tu-sach';
  return Response.redirect(back, 303);
}
