import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AuthHandlers, type AuthTenant, type LinkResult, SessionStore, ValkeyStore } from '@unilib/auth';
import { headers } from 'next/headers';
import { cache } from 'react';
import { ApiError, callApi } from './api';

interface AuthConfig {
  readonly tenant: string;
  readonly issuer: string;
  readonly webClientId: string;
  readonly scope: string;
}

const known = new Map<string, { expiresAt: number; tenant: AuthTenant }>();

async function tenantOf(host: string): Promise<AuthTenant | null> {
  const cached = known.get(host);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;
  let config: AuthConfig;
  try {
    config = await callApi<AuthConfig>(host, '/v1/auth/config');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
  if (!/^[a-z0-9-]+$/.test(config.tenant)) throw new Error('Mã trường không hợp lệ');
  // Kho bí mật ghi mỗi client secret ra một tệp: <SECRETS_DIR>/<mã trường>/oidc-web
  const file = join(process.env.SECRETS_DIR ?? '/run/secrets/unilib', config.tenant, 'oidc-web');
  const tenant: AuthTenant = {
    slug: config.tenant,
    issuer: config.issuer,
    clientId: config.webClientId,
    clientSecret: (await readFile(file, 'utf8')).trim(),
    scope: config.scope,
    secondFactors: [],
  };
  known.set(host, { expiresAt: Date.now() + 60_000, tenant });
  return tenant;
}

let handlers: AuthHandlers | undefined;

/** Tạo khi cần, để `next build` không phải nối Valkey. */
export function auth(): AuthHandlers {
  if (!handlers) {
    const store = new ValkeyStore(process.env.VALKEY_URL ?? 'redis://127.0.0.1:6379');
    handlers = new AuthHandlers({
      app: 'web',
      store,
      sessions: new SessionStore(store, 'web'),
      tenantOf,
      link: async (host, { accessToken, idToken }) =>
        (await callApi<{ result: LinkResult }>(host, '/v1/auth/link', { token: accessToken, body: { idToken } })).result,
      onFailure: async (host, reason) => {
        const key = process.env.AUTH_FAILURE_KEY;
        if (key) await callApi(host, '/v1/auth/failures', { token: key, body: { app: 'web', reason } });
      },
      insecure: process.env.ALLOW_HTTP === '1',
    });
  }
  return handlers;
}

export const currentHost = cache(async () => (await headers()).get('host') ?? '');

/** Mã truy cập của người đang đăng nhập, hoặc null. Chỉ dùng phía máy chủ. */
export const accessToken = cache(async (): Promise<string | null> => {
  const [host, cookie] = [await currentHost(), (await headers()).get('cookie')];
  try {
    return (await auth().session(host, cookie))?.accessToken ?? null;
  } catch (error) {
    // Valkey hoặc máy chủ định danh hỏng: phần công khai của cổng vẫn phải mở được.
    console.error('Không đọc được phiên:', host, (error as Error).message);
    return null;
  }
});

export interface Me {
  readonly kind: 'member' | 'guest';
  readonly name: string | null;
}

export const me = cache(async (): Promise<Me | null> => {
  const token = await accessToken();
  if (!token) return null;
  try {
    return await callApi<Me>(await currentHost(), '/v1/me', { token });
  } catch (error) {
    // Hồ sơ đã bị khoá ở UniLib, hoặc token không còn được nhận: coi như chưa đăng nhập.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
});
