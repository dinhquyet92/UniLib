// Đăng ký và quản lý thiết bị đọc offline (docs/dac-ta/doc-offline.md mục 3, 6). Khoá riêng của máy không rời trình duyệt;
// hành động của máy chính chứng minh bằng chữ ký trong header X-Device-Proof.
import { forgetDevice, getDevice, getDeviceKey, kvDel, kvGet, kvSet, setDevice } from './store';

export interface DeviceInfo {
  readonly id: string;
  readonly name: string;
  readonly primary: boolean;
  readonly createdAt: string;
  readonly lastSeenAt: string;
}
export interface DevicesView {
  readonly enabled: boolean;
  readonly limit: number;
  readonly devices: DeviceInfo[];
  readonly requests: { readonly id: string; readonly name: string; readonly createdAt: string }[];
  readonly reset: { readonly effectiveAt: string } | null;
}
export type Registration =
  | { readonly status: 'active'; readonly id: string; readonly seq: number; readonly primary: boolean }
  | { readonly status: 'pending'; readonly requestId: string; readonly code: string }
  | { readonly status: 'error'; readonly reason: string };
export interface Pending {
  readonly requestId: string;
  readonly name: string;
  /** Rỗng với yêu cầu đặt lại: không có mã, chỉ chờ hết thời gian. */
  readonly code: string;
  /** Có khi đây là yêu cầu đặt lại: lúc máy này thành máy chính. */
  readonly resetAt?: string;
}

export const b64 = (bytes: ArrayBuffer | Uint8Array): string => {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < u8.length; i += 0x8000) out += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(out);
};
export const unb64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const ALGO = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** Đường API → đường của cổng web, nơi giữ mã truy cập ở phía máy chủ. */
function viaWeb(apiPath: string): string {
  if (apiPath === '/v1/read-sessions/cache-events') return '/api/thiet-bi/events';
  return `/api/thiet-bi${apiPath.slice('/v1/devices'.length)}`;
}

export async function sign(message: string): Promise<string | null> {
  const key = await getDeviceKey();
  if (!key) return null;
  return b64(await crypto.subtle.sign(ALGO, key, new TextEncoder().encode(message)));
}

async function proof(method: string, apiPath: string): Promise<string | null> {
  const device = await getDevice();
  if (!device) return null;
  const at = Date.now();
  const sig = await sign(`${method} ${apiPath}|${at}`);
  return sig && `${device.id}.${at}.${sig}`;
}

interface CallResult<T> {
  readonly status: number;
  readonly body: T;
}

/** `signed`: kèm bằng chứng của máy này. Không đăng ký thì không ký được và trả 401 giả. */
export async function call<T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'DELETE', apiPath: string, options: { body?: object; signed?: boolean } = {},
): Promise<CallResult<T>> {
  const headers: Record<string, string> = {};
  if (options.signed) {
    const value = await proof(method, apiPath);
    if (!value) return { status: 401, body: { reason: 'no_device' } as T };
    headers['x-device-proof'] = value;
  }
  if (options.body) headers['content-type'] = 'application/json';
  const response = await fetch(viaWeb(apiPath), {
    method, headers, cache: 'no-store', ...(options.body && { body: JSON.stringify(options.body) }),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T };
}

export async function listDevices(): Promise<DevicesView | null> {
  const { status, body } = await call<DevicesView>('GET', '/v1/devices');
  return status === 200 ? body : null;
}

/** Tạo khoá cho máy này và xin đăng ký. Máy đầu tiên thành máy chính ngay; máy sau hiện mã chờ máy chính duyệt. */
export async function registerThisDevice(name: string): Promise<Registration> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const { status, body } = await call<Record<string, unknown>>('POST', '/v1/devices', { body: { name, publicKey } });
  if (status !== 200 && status !== 201) return { status: 'error', reason: String(body.reason ?? body.error ?? status) };
  await kvSet('devkey', pair.privateKey);
  if (body.status === 'active') {
    await setDevice({ id: body.id as string, seq: body.seq as number, name });
    await kvDel('pending');
    return { status: 'active', id: body.id as string, seq: body.seq as number, primary: body.primary === true };
  }
  const pending: Pending = { requestId: body.requestId as string, name, code: body.code as string };
  await kvSet('pending', pending);
  return { status: 'pending', requestId: pending.requestId, code: pending.code };
}

export const getPending = () => kvGet<Pending>('pending');

/** Máy đang chờ duyệt hỏi lại; được duyệt thì lưu thành máy đã đăng ký. */
export async function pollRegistration(): Promise<'none' | 'pending' | 'active' | 'ended'> {
  const pending = await getPending();
  if (!pending) return 'none';
  const { status, body } = await call<{ status?: string; id?: string; seq?: number }>('GET', `/v1/devices/requests/${pending.requestId}`);
  if (status !== 200) return 'pending';
  if (body.status === 'active' && body.id) {
    await setDevice({ id: body.id, seq: body.seq ?? 1, name: pending.name });
    await kvDel('pending');
    return 'active';
  }
  if (body.status === 'cancelled' || body.status === 'expired' || body.status === 'locked') {
    await kvDel('pending');
    return 'ended';
  }
  return 'pending';
}

export const cancelPending = () => kvDel('pending');

export async function approve(requestId: string, code: string) {
  const { status, body } = await call<{ reason?: string; error?: string }>('POST', `/v1/devices/requests/${requestId}/approve`, {
    body: { code }, signed: true,
  });
  return { ok: status === 200, status, reason: body.reason ?? body.error };
}

export async function removeDevice(id: string) {
  const { status, body } = await call<{ reason?: string }>('DELETE', `/v1/devices/${id}`, { signed: true });
  if (status === 200 || status === 204) {
    if ((await getDevice())?.id === id) await forgetDevice();
    return { ok: true as const };
  }
  return { ok: false as const, status, reason: body.reason };
}

export async function makePrimary(id: string) {
  const { status, body } = await call<{ reason?: string }>('POST', `/v1/devices/${id}/make-primary`, { signed: true });
  return { ok: status === 200, status, reason: body.reason };
}

/** Mất máy chính: máy này xin làm máy chính sau thời gian chờ. Khoá mới được tạo ngay và giữ ở đây. */
export async function requestReset(name: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const { status, body } = await call<{ requestId?: string; effectiveAt?: string; reason?: string }>('POST', '/v1/devices/reset', { body: { name, publicKey } });
  if (status !== 200 || !body.requestId) return { ok: false as const, effectiveAt: undefined, reason: body.reason };
  await kvSet('devkey', pair.privateKey);
  await kvSet('pending', { requestId: body.requestId, name, code: '', resetAt: body.effectiveAt } satisfies Pending);
  return { ok: true as const, effectiveAt: body.effectiveAt, reason: undefined };
}

/** Máy đã đăng ký huỷ bằng chữ ký; máy đang chờ chính là người xin thì huỷ bằng mã yêu cầu của mình. */
export async function cancelReset() {
  const pending = await getPending();
  const { status } = await call('POST', '/v1/devices/reset/cancel', pending?.resetAt ? { body: { requestId: pending.requestId } } : { body: {}, signed: true });
  if (status === 200 && pending?.resetAt) await kvDel('pending');
  return status === 200;
}
