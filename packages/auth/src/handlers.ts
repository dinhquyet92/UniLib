import { randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import * as oidc from 'openid-client';
import type { ActiveSession, Refresh, SessionStore } from './sessions.js';
import type { ValkeyStore } from './valkey-store.js';

export interface AuthTenant {
  readonly slug: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope: string;
  /** Khác rỗng: ID token phải có ít nhất một giá trị amr trong danh sách này. */
  readonly secondFactors: readonly string[];
}

export type LinkResult = 'linked' | 'no_code' | 'not_found' | 'conflict';

export interface AuthHandlersOptions {
  readonly app: 'web' | 'admin';
  readonly store: ValkeyStore;
  readonly sessions: SessionStore;
  /** null: tên miền không thuộc trường nào, hoặc trường chưa cấu hình đăng nhập. */
  readonly tenantOf: (host: string) => Promise<AuthTenant | null>;
  /** Báo cho API nối tài khoản với hồ sơ của trường. Lỗi thì không mở phiên. */
  readonly link: (host: string, tokens: { accessToken: string; idToken: string }) => Promise<LinkResult>;
  /** Báo đăng nhập hỏng để API ghi nhật ký (không kèm tên đăng nhập). Lỗi ở đây bị bỏ qua, không làm chậm hay hỏng trang đăng nhập. */
  readonly onFailure?: (host: string, reason: string) => Promise<void>;
  /** Chỉ cho máy phát triển và bài thử: chạy qua http, cookie không có Secure. */
  readonly insecure?: boolean;
}

interface PendingLogin {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly returnTo: string;
}

const LOGIN_TTL = 600;
const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/** Bốn địa chỉ đăng nhập dùng chung cho hai ứng dụng Next.js, viết theo Request/Response chuẩn. */
export class AuthHandlers {
  private readonly configs = new Map<string, { config: Promise<oidc.Configuration>; expiresAt: number }>();
  private readonly keys = new Map<string, JWTVerifyGetKey>();

  constructor(private readonly options: AuthHandlersOptions) {}

  /** GET /api/auth/login?ve=/duong-dan&lai=1 */
  async login(request: Request): Promise<Response> {
    const site = await this.site(request);
    if (!site) return notFound();
    const { origin, tenant } = site;
    let config: oidc.Configuration;
    try {
      config = await this.config(tenant);
    } catch (error) {
      console.error('Không gọi được máy chủ định danh:', tenant.slug, (error as Error).message);
      return redirect(`${origin}/?dang-nhap=loi`, []);
    }
    const query = new URL(request.url).searchParams;
    const pending: PendingLogin = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      returnTo: safePath(query.get('ve'), origin),
    };
    const id = randomBytes(32).toString('base64url');
    await this.options.store.set(this.loginKey(tenant, id), JSON.stringify(pending), LOGIN_TTL);

    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: `${origin}/api/auth/callback`,
      scope: tenant.scope,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(pending.verifier),
      code_challenge_method: 'S256',
      ...(query.get('lai') === '1' && { prompt: 'login' }),
    });
    return redirect(url.href, [this.cookie('login', id, LOGIN_TTL)]);
  }

  private report(host: string, reason: string): void {
    const { onFailure } = this.options;
    if (!onFailure) return;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2000).unref());
    void Promise.race([onFailure(host, reason), timeout]).catch(() => undefined);
  }

  /** GET /api/auth/callback */
  async callback(request: Request): Promise<Response> {
    const site = await this.site(request);
    if (!site) return notFound();
    const { origin, host, tenant } = site;
    const clear = this.cookie('login', '', 0);
    const fail = (reason: string) => {
      this.report(host, reason);
      return redirect(`${origin}/?dang-nhap=${reason}`, [clear]);
    };

    const loginId = this.readCookie(request, 'login');
    const raw = loginId && (await this.options.store.take(this.loginKey(tenant, loginId)));
    if (!raw) return fail('het-han');
    const pending = JSON.parse(raw) as PendingLogin;

    // Dựng lại từ địa chỉ công khai: request.url có thể mang tên máy nội bộ sau proxy.
    const current = new URL(`${origin}/api/auth/callback${new URL(request.url).search}`);
    let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;
    try {
      tokens = await oidc.authorizationCodeGrant(await this.config(tenant), current, {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      if (error instanceof oidc.AuthorizationResponseError) return fail('tu-choi');
      console.error('Đăng nhập lỗi:', tenant.slug, (error as Error).message);
      return fail('loi');
    }
    const claims = tokens.claims();
    if (!claims || !tokens.id_token) return fail('loi');
    if (tenant.secondFactors.length) {
      const amr = Array.isArray(claims.amr) ? claims.amr.map(String) : [];
      if (!amr.some((method) => tenant.secondFactors.includes(method))) return fail('thieu-buoc-hai');
    }
    try {
      await this.options.link(host, { accessToken: tokens.access_token, idToken: tokens.id_token });
    } catch (error) {
      console.error('Nối tài khoản lỗi:', tenant.slug, (error as Error).message);
      return fail('loi');
    }

    // Luôn cấp mã phiên mới, và bỏ phiên cũ của trình duyệt này nếu có.
    const previous = this.readCookie(request, 'session');
    if (previous) await this.options.sessions.destroy(tenant.slug, previous);
    const session = await this.options.sessions.create(tenant.slug, {
      sub: claims.sub,
      sid: typeof claims.sid === 'string' ? claims.sid : null,
      createdAt: Date.now(),
      idToken: tokens.id_token,
      ...tokenFields(tokens),
    });
    return redirect(origin + pending.returnTo, [clear, this.cookie('session', session)]);
  }

  /** POST /api/auth/logout, từ biểu mẫu trên trang. */
  async logout(request: Request): Promise<Response> {
    const site = await this.site(request);
    if (!site) return notFound();
    const { origin, tenant } = site;
    if (request.headers.get('origin') !== origin) return new Response(null, { status: 403 });

    const id = this.readCookie(request, 'session');
    const session = id ? await this.options.sessions.destroy(tenant.slug, id) : null;
    const clear = this.cookie('session', '', 0);
    if (!session) return redirect(`${origin}/`, [clear]);
    try {
      // Kết thúc cả phiên ở máy chủ định danh, nếu không người kế tiếp ở máy dùng chung
      // chỉ cần bấm "Đăng nhập" là vào tài khoản cũ.
      const url = oidc.buildEndSessionUrl(await this.config(tenant), {
        id_token_hint: session.idToken,
        post_logout_redirect_uri: `${origin}/`,
      });
      return redirect(url.href, [clear]);
    } catch (error) {
      console.error('Không gọi được trang đăng xuất:', tenant.slug, (error as Error).message);
      return redirect(`${origin}/?dang-nhap=chua-thoat-het`, [clear]);
    }
  }

  /** POST /api/auth/backchannel-logout, do máy chủ định danh gọi thẳng, không qua trình duyệt. */
  async backchannelLogout(request: Request): Promise<Response> {
    const site = await this.site(request);
    if (!site) return notFound();
    const { tenant } = site;
    const reply = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
    const token = new URLSearchParams(await request.text()).get('logout_token');
    if (!token) return reply(400);

    const metadata = (await this.config(tenant)).serverMetadata();
    let claims: Awaited<ReturnType<typeof jwtVerify>>['payload'];
    try {
      let keys = this.keys.get(tenant.issuer);
      if (!keys) this.keys.set(tenant.issuer, (keys = createRemoteJWKSet(new URL(metadata.jwks_uri as string))));
      ({ payload: claims } = await jwtVerify(token, keys, {
        issuer: tenant.issuer,
        audience: tenant.clientId,
        algorithms: ['RS256', 'PS256', 'ES256'],
        requiredClaims: ['iat', 'jti', 'events'],
        maxTokenAge: '5m',
        clockTolerance: 5,
      }));
    } catch {
      return reply(400);
    }
    const events = claims.events as Record<string, unknown> | null;
    const { sid, sub, jti } = claims;
    if (!events || typeof events !== 'object' || !(LOGOUT_EVENT in events) || 'nonce' in claims) return reply(400);
    if (typeof sid !== 'string' && typeof sub !== 'string') return reply(400);
    // Mỗi token chỉ dùng một lần, tránh bị phát lại để đá người dùng ra liên tục.
    const seen = `t:${tenant.slug}:${this.options.app}:logout-jti:${jti}`;
    if (!(await this.options.store.setIfAbsent(seen, '1', 600))) return reply(400);

    if (typeof sid === 'string') await this.options.sessions.destroyBy(tenant.slug, 'sid', sid);
    else await this.options.sessions.destroyBy(tenant.slug, 'sub', sub as string);
    return reply(200);
  }

  /** Phiên của yêu cầu hiện tại, hoặc null. */
  async session(host: string, cookieHeader: string | null): Promise<ActiveSession | null> {
    const id = readCookie(cookieHeader, this.cookieName('session'));
    if (!id) return null;
    const tenant = await this.options.tenantOf(host);
    if (!tenant) return null;
    const refresh: Refresh = async (refreshToken) => {
      try {
        return tokenFields(await oidc.refreshTokenGrant(await this.config(tenant), refreshToken));
      } catch (error) {
        if (error instanceof oidc.ResponseBodyError && error.error === 'invalid_grant') return 'rejected';
        throw error;
      }
    };
    return this.options.sessions.read(tenant.slug, id, refresh);
  }

  private async site(request: Request) {
    const host = request.headers.get('host');
    if (!host || !/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
    const tenant = await this.options.tenantOf(host);
    if (!tenant) return null;
    return { host, tenant, origin: `${this.options.insecure ? 'http' : 'https'}://${host.toLowerCase()}` };
  }

  private config(tenant: AuthTenant): Promise<oidc.Configuration> {
    const key = JSON.stringify([tenant.issuer, tenant.clientId, tenant.clientSecret]);
    const cached = this.configs.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.config;
    // Gửi bí mật trong thân yêu cầu, không dùng header Basic: chuẩn bắt mã hoá "_" thành
    // "%5F" trong header, còn WSO2 7.1 không giải mã nên từ chối client id có dấu "_".
    const config = oidc.discovery(
      new URL(tenant.issuer),
      tenant.clientId,
      undefined,
      oidc.ClientSecretPost(tenant.clientSecret),
      {
        timeout: 5,
        execute: [oidc.enableNonRepudiationChecks, ...(this.options.insecure ? [oidc.allowInsecureRequests] : [])],
      },
    );
    this.configs.set(key, { config, expiresAt: Date.now() + 3_600_000 });
    config.catch(() => this.configs.delete(key));
    return config;
  }

  private loginKey(tenant: AuthTenant, id: string): string {
    return `t:${tenant.slug}:${this.options.app}:login:${id}`;
  }

  // Tiền tố __Host- buộc trình duyệt chỉ nhận cookie có Secure, không có Domain: cookie của
  // trường này không bao giờ được gửi tới tên miền của trường khác.
  private cookieName(kind: 'login' | 'session'): string {
    return `${this.options.insecure ? '' : '__Host-'}unilib_${this.options.app}_${kind}`;
  }

  private cookie(kind: 'login' | 'session', value: string, maxAge?: number): string {
    const parts = [`${this.cookieName(kind)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
    if (!this.options.insecure) parts.push('Secure');
    if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
    return parts.join('; ');
  }

  private readCookie(request: Request, kind: 'login' | 'session'): string | null {
    return readCookie(request.headers.get('cookie'), this.cookieName(kind));
  }
}

function tokenFields(tokens: oidc.TokenEndpointResponse) {
  return {
    accessToken: tokens.access_token,
    accessExpiresAt: Date.now() + (tokens.expires_in ?? 60) * 1000,
    refreshToken: tokens.refresh_token ?? null,
    ...(tokens.id_token && { idToken: tokens.id_token }),
  };
}

function readCookie(header: string | null, name: string): string | null {
  for (const part of header?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() === name) {
      const value = part.slice(at + 1).trim();
      return /^[\w-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

/** Chỉ quay về trang trong chính cổng này, tránh bị mượn làm bàn đạp dẫn tới trang giả. */
function safePath(path: string | null, origin: string): string {
  if (!path?.startsWith('/')) return '/';
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? url.pathname + url.search : '/';
  } catch {
    return '/';
  }
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 303, headers });
}

function notFound(): Response {
  return new Response(null, { status: 404 });
}
