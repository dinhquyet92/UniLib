import { accessToken } from '../../../../lib/auth';
import { forward } from '../../../../lib/forward';

type Context = { params: Promise<{ path?: string[] }> };

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** Chỉ chuyển đúng các đường của sổ thiết bị đọc offline (docs/dac-ta/doc-offline.md mục 6). */
const ROUTES: readonly { readonly method: string; readonly path: RegExp; readonly api: (path: string) => string; readonly max: number }[] = [
  { method: 'GET', path: /^$/, api: () => '/v1/devices', max: 0 },
  { method: 'POST', path: /^$/, api: () => '/v1/devices', max: 2_000 },
  { method: 'GET', path: new RegExp(`^/requests/${ID}$`, 'i'), api: (p) => `/v1/devices${p}`, max: 0 },
  { method: 'POST', path: new RegExp(`^/requests/${ID}/approve$`, 'i'), api: (p) => `/v1/devices${p}`, max: 500 },
  { method: 'DELETE', path: new RegExp(`^/${ID}$`, 'i'), api: (p) => `/v1/devices${p}`, max: 0 },
  { method: 'POST', path: new RegExp(`^/${ID}/make-primary$`, 'i'), api: (p) => `/v1/devices${p}`, max: 500 },
  { method: 'POST', path: /^\/reset(\/cancel)?$/, api: (p) => `/v1/devices${p}`, max: 500 },
  { method: 'POST', path: /^\/events$/, api: () => '/v1/read-sessions/cache-events', max: 40_000 },
];
const PROOF = /^[0-9a-f-]{36}\.\d{10,14}\.[A-Za-z0-9+/]{40,200}={0,2}$/i;

/**
 * Trang tài khoản và trình đọc gọi vào đây; mã truy cập ở lại phía máy chủ. Bằng chứng thiết bị (chữ ký ECDSA của máy)
 * đi nguyên trong header để API kiểm, cổng web không có khoá nào.
 */
async function handle(request: Request, { params }: Context): Promise<Response> {
  const rest = `/${((await params).path ?? []).join('/')}`.replace(/^\/$/, '');
  const found = ROUTES.find(({ method, path }) => method === request.method && path.test(rest));
  if (!found) return answer(404);
  const host = request.headers.get('host');
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) return answer(403);
  }
  if (!host) return answer(400);
  const token = await accessToken();
  if (!token) return answer(401);
  const proof = request.headers.get('x-device-proof');
  if (proof !== null && !PROOF.test(proof)) return answer(400);
  let body: Buffer | undefined;
  if (found.max > 0) {
    const text = await request.text();
    if (text.length > found.max) return answer(413);
    body = Buffer.from(text || '{}');
  }
  try {
    const reply = await forward(host, found.api(rest), {
      method: request.method, token, ...(body && { body }), ...(proof && { headers: { 'x-device-proof': proof } }),
    });
    return new Response(new Uint8Array(reply.body), {
      status: reply.status, headers: { 'content-type': reply.contentType ?? 'application/json', 'cache-control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Không gọi được sổ thiết bị:', (error as Error).message);
    return answer(502);
  }
}

export { handle as GET, handle as POST, handle as DELETE };

const answer = (status: number) => Response.json({}, { status, headers: { 'cache-control': 'private, no-store' } });
