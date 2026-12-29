import { accessToken } from '../../../../../lib/auth';
import { forward } from '../../../../../lib/forward';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DEVICE = /^[0-9a-f]{64}$/;
const answer = (status: number, body: object = {}) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Xin vé tải bản sao đã duyệt. Vé chỉ dùng được ở trình duyệt có cookie khớp `device`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return answer(403);
  const { id } = await params;
  const { device } = ((await request.json().catch(() => null)) ?? {}) as { device?: unknown };
  if (!UUID.test(id) || typeof device !== 'string' || !DEVICE.test(device)) return answer(400);
  const token = await accessToken();
  if (!token) return answer(401, { code: 'login' });
  try {
    const { status, body } = await forward(host, `/v1/copy-requests/${id}/start`, { method: 'POST', token, body: Buffer.from(JSON.stringify({ device })) });
    if (status === 401 || status === 403) return answer(401, { code: 'login' });
    return answer(status, JSON.parse(body.toString('utf8')) as object);
  } catch (error) {
    console.error('Tải bản sao không gọi được API:', (error as Error).message);
    return answer(502);
  }
}
