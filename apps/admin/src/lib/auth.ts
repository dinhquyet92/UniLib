import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AuthHandlers, type AuthTenant, type LinkResult, SessionStore, ValkeyStore } from '@unilib/auth';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { ApiError, callApi } from './api';

interface AuthConfig {
  readonly tenant: string;
  readonly issuer: string;
  readonly adminClientId: string | null;
  readonly scope: string;
  readonly secondFactors: string[];
}

const known = new Map<string, { expiresAt: number; tenant: AuthTenant }>();

/** null: trường chưa mở được phần quản trị. Thiếu khai báo bước xác thực thứ hai cũng là chưa mở (docs/04, mục 4.2). */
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
  if (!config.adminClientId || !config.secondFactors.length) return null;
  if (!/^[a-z0-9-]+$/.test(config.tenant)) throw new Error('Mã trường không hợp lệ');
  // Kho bí mật ghi mỗi client secret ra một tệp: <SECRETS_DIR>/<mã trường>/oidc-admin
  const file = join(process.env.SECRETS_DIR ?? '/run/secrets/unilib', config.tenant, 'oidc-admin');
  const tenant: AuthTenant = {
    slug: config.tenant,
    issuer: config.issuer,
    clientId: config.adminClientId,
    clientSecret: (await readFile(file, 'utf8')).trim(),
    scope: config.scope,
    secondFactors: config.secondFactors,
  };
  known.set(host, { expiresAt: Date.now() + 60_000, tenant });
  return tenant;
}

let handlers: AuthHandlers | undefined;

/** Cookie và khoá Valkey mang tên "admin", nên phiên của cổng bạn đọc không mở được ứng dụng này. */
export function auth(): AuthHandlers {
  if (!handlers) {
    const store = new ValkeyStore(process.env.VALKEY_URL ?? 'redis://127.0.0.1:6379');
    handlers = new AuthHandlers({
      app: 'admin',
      store,
      sessions: new SessionStore(store, 'admin'),
      tenantOf,
      link: async (host, { accessToken, idToken }) =>
        (await callApi<{ result: LinkResult }>(host, '/v1/auth/link', { token: accessToken, body: { idToken } })).result,
      onFailure: async (host, reason) => {
        const key = process.env.AUTH_FAILURE_KEY;
        if (key) await callApi(host, '/v1/auth/failures', { token: key, body: { app: 'admin', reason } });
      },
      insecure: process.env.ALLOW_HTTP === '1',
    });
  }
  return handlers;
}

export const currentHost = cache(async () => (await headers()).get('host') ?? '');
export const loginReady = cache(async () => (await tenantOf(await currentHost())) !== null);

export const accessToken = cache(async (): Promise<string | null> =>
  (await auth().session(await currentHost(), (await headers()).get('cookie')))?.accessToken ?? null,
);

export interface Me {
  readonly kind: 'member' | 'guest';
  readonly name: string | null;
  readonly roles: { role: string; libraryId: string | null }[];
}

export const me = cache(async (): Promise<Me | null> => {
  const [token, host] = await Promise.all([accessToken(), currentHost()]);
  if (!token) return null;
  try {
    // Người duyệt luận văn của khoa không phải vai trò được cấp (docs/dac-ta/phap-ly-vn.md, mục 3.6). Thêm một tên riêng của giao diện để hiện menu.
    const [user, units] = await Promise.all([
      callApi<Me>(host, '/v1/me', { token }),
      callApi<unknown[]>(host, '/v1/unit-reviews/units', { token }).catch(() => []),
    ]);
    return units.length ? { ...user, roles: [...user.roles, { role: 'unit_reviewer', libraryId: null }] } : user;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
});

/** Gọi ở đầu mỗi trang nghiệp vụ. Đây chỉ là để hiện đúng trang; API mới là nơi quyết định quyền. */
export function requireCataloger(path: string): Promise<{ user: Me; token: string }> {
  return requireRole('cataloger', path);
}

/** Trang cấu hình của quản trị trường. Vai trò này không mở được trang biên mục, và ngược lại. */
export function requireTenantAdmin(path: string): Promise<{ user: Me; token: string }> {
  return requireRole('tenant_admin', path);
}

/** role: một vai trò, hoặc danh sách mà có một là đủ. */
export async function requireRole(role: string | readonly string[], path: string): Promise<{ user: Me; token: string }> {
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=${encodeURIComponent(path)}`);
  if (!user.roles.some((grant) => [role].flat().includes(grant.role))) redirect('/');
  return { user, token };
}

export const hasRole = (user: Me, role: string) => user.roles.some((grant) => grant.role === role);
/** Biên mục toàn trường: bộ sưu tập, khoa của biểu ghi, nhập bảng tính. */
export const wholeSchool = (user: Me) => user.roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null);
