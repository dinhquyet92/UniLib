import { accessToken } from '../../../lib/auth';
import { forward } from '../../../lib/forward';
import { MANUAL_KINDS, PURPOSES } from '../../../features/du-lieu/data';

const PAGE = '/tai-khoan/du-lieu';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Các biểu mẫu của trang "Dữ liệu của tôi" gửi về đây (trường `viec` chọn việc). Mã truy cập ở lại phía máy chủ.
 * Chỉ nhận yêu cầu từ chính trang này. Tải về trả thẳng tệp ZIP; các việc còn lại quay lại trang kèm mã kết quả.
 */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return new Response(null, { status: 403 });
  const form = await request.formData().catch(() => null);
  if (!form) return new Response(null, { status: 400 });
  const token = await accessToken();
  if (!token) return back(origin, 'dang-nhap');
  const task = form.get('viec');
  try {
    if (task === 'tai-ve') return await download(origin, host, token);
    if (task === 'dong-y') return back(origin, await consent(host, token, form));
    if (task === 'yeu-cau') return back(origin, await open(host, token, form));
    if (task === 'huy') return back(origin, await cancel(host, token, form));
    return new Response(null, { status: 400 });
  } catch (error) {
    console.error('Không làm được việc ở "Dữ liệu của tôi":', (error as Error).message);
    return back(origin, 'loi');
  }
}

function back(origin: string, code: string): Response {
  const target = new URL(PAGE, origin);
  target.searchParams.set('ket-qua', code);
  target.hash = 'ket-qua';
  return Response.redirect(target, 303);
}

/** Lỗi chung của mọi việc: 401 do phiên cũ (cần đăng nhập lại để xác nhận) hay hết phiên. */
async function failure(status: number, body: Buffer): Promise<string> {
  if (status === 401) {
    try {
      if ((JSON.parse(body.toString('utf8')) as { code?: string }).code === 'reauth_required') return 'dang-nhap-lai';
    } catch { /* không phải JSON */ }
    return 'dang-nhap';
  }
  return status === 403 ? 'dang-nhap' : 'loi';
}

async function download(origin: string, host: string, token: string): Promise<Response> {
  const reply = await forward(host, '/v1/me/data/export', { method: 'POST', token, headers: { accept: 'application/zip' } });
  if (reply.status === 200) {
    return new Response(new Uint8Array(reply.body), {
      status: 200,
      headers: {
        'content-type': reply.contentType ?? 'application/zip',
        'content-disposition': `attachment; filename="du-lieu-ca-nhan-${new Date().toISOString().slice(0, 10)}.zip"`,
        'cache-control': 'no-store',
      },
    });
  }
  return back(origin, reply.status === 429 ? 'han-muc' : await failure(reply.status, reply.body));
}

async function consent(host: string, token: string, form: FormData): Promise<string> {
  const purpose = form.get('muc-dich');
  if (typeof purpose !== 'string' || !(PURPOSES as readonly string[]).includes(purpose)) return 'sai';
  const granted = form.get('bat') === 'co';
  const { status, body } = await forward(host, `/v1/me/data/consents/${purpose}`, { method: 'PUT', token, body: Buffer.from(JSON.stringify({ granted })) });
  return status < 300 ? 'dong-y-luu' : failure(status, body);
}

async function open(host: string, token: string, form: FormData): Promise<string> {
  const kind = form.get('loai');
  const note = form.get('ghi-chu');
  if (typeof kind !== 'string' || !(MANUAL_KINDS as readonly string[]).includes(kind)) return 'sai';
  const detail = typeof note === 'string' ? note.trim() : '';
  if (detail.length > 2000) return 'sai';
  const { status, body } = await forward(host, '/v1/me/data/requests', { method: 'POST', token, body: Buffer.from(JSON.stringify({ kind, ...(detail && { detail }) })) });
  if (status < 300) return 'yeu-cau-gui';
  if (status === 409) return 'trung';
  return status === 422 ? 'sai' : failure(status, body);
}

async function cancel(host: string, token: string, form: FormData): Promise<string> {
  const id = form.get('ma');
  if (typeof id !== 'string' || !UUID.test(id)) return 'khong-con';
  const { status, body } = await forward(host, `/v1/me/data/requests/${id}/cancel`, { method: 'POST', token, body: Buffer.from('{}') });
  if (status < 300) return 'yeu-cau-huy';
  return status === 404 ? 'khong-con' : failure(status, body);
}
