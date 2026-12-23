import { randomUUID } from 'node:crypto';
import { TestIdp } from '@unilib/test-idp';
import { Redis } from 'iovalkey';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthHandlers, type AuthTenant, SessionStore, ValkeyStore } from '../src/index.js';

const VALKEY = process.env.TEST_VALKEY_URL ?? 'redis://127.0.0.1:6379';
const run = randomUUID().slice(0, 8);
const hostA = `lib.a-${run}.example`;
const hostB = `lib.b-${run}.example`; // dùng CHUNG máy chủ định danh với A

let idp: TestIdp;
let store: ValkeyStore;
let raw: Redis;
let tenants: Record<string, AuthTenant>;
let web: AuthHandlers;
const link = vi.fn(async () => 'linked' as const);

const handlers = (over: Partial<ConstructorParameters<typeof AuthHandlers>[0]> = {}) => {
  const app = over.app ?? 'web';
  return new AuthHandlers({
    app,
    store,
    sessions: new SessionStore(store, app),
    tenantOf: async (host) => tenants[host] ?? null,
    link,
    insecure: true,
    ...over,
  });
};

/** Một trình duyệt tối giản: giữ cookie theo từng tên miền. */
class Browser {
  readonly jar = new Map<string, Map<string, string>>();
  cookies(host: string): string {
    return [...(this.jar.get(host) ?? [])].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  request(host: string, path: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    headers.set('host', host);
    if (this.cookies(host)) headers.set('cookie', this.cookies(host));
    // Địa chỉ nội bộ sau proxy, khác địa chỉ công khai.
    return new Request(`http://10.0.0.5:3000${path}`, { ...init, headers });
  }
  keep(host: string, response: Response): Response {
    const jar = this.jar.get(host) ?? new Map<string, string>();
    for (const cookie of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (/Max-Age=0/.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    this.jar.set(host, jar);
    return response;
  }
  async start(auth: AuthHandlers, host: string, query = ''): Promise<string> {
    const reply = this.keep(host, await auth.login(this.request(host, `/api/auth/login${query}`)));
    expect(reply.status).toBe(303);
    const back = await fetch(reply.headers.get('location') as string, { redirect: 'manual' });
    const url = new URL(back.headers.get('location') as string);
    return url.pathname + url.search;
  }
  async finish(auth: AuthHandlers, host: string, path: string): Promise<string> {
    const reply = this.keep(host, await auth.callback(this.request(host, path)));
    expect(reply.status).toBe(303);
    return reply.headers.get('location') as string;
  }
  async login(auth: AuthHandlers, host: string, query = ''): Promise<string> {
    return this.finish(auth, host, await this.start(auth, host, query));
  }
  session(auth: AuthHandlers, host: string) {
    return auth.session(host, this.cookies(host));
  }
}

beforeAll(async () => {
  idp = await TestIdp.start({ 'a_web': 'bi-mat-a', 'b_web': 'bi-mat-b', 'a_admin': 'bi-mat-c' });
  store = new ValkeyStore(VALKEY);
  raw = new Redis(VALKEY);
  const base = { issuer: idp.issuer, scope: 'openid profile email', secondFactors: [] };
  tenants = {
    [hostA]: { ...base, slug: `a-${run}`, clientId: 'a_web', clientSecret: 'bi-mat-a' },
    [hostB]: { ...base, slug: `b-${run}`, clientId: 'b_web', clientSecret: 'bi-mat-b' },
  };
  web = handlers();
});
afterAll(async () => {
  await Promise.all([idp?.stop(), store?.close(), raw?.quit()]);
});
beforeEach(() => {
  idp.user = { sub: randomUUID(), code: 'SV-1' };
});
afterEach(() => {
  Object.assign(idp, { tamper: null, refreshDelayMs: 0, accessTokenTtl: 300, refreshCalls: 0 });
  idp.locked.clear();
  link.mockClear();
  vi.restoreAllMocks();
});

const sessionKeys = (slug: string) => raw.keys(`t:${slug}:*:session:*`);

describe('Đăng nhập', () => {
  it('Đi hết luồng, quay lại đúng trang, báo API nối tài khoản, cookie an toàn', async () => {
    const browser = new Browser();
    expect(await browser.login(web, hostA, '?ve=/sach/12%3Ftab=2')).toBe(`http://${hostA}/sach/12?tab=2`);
    const session = await browser.session(web, hostA);
    expect(session?.sub).toBe(idp.user?.sub);
    expect(link).toHaveBeenCalledWith(hostA, { accessToken: session?.accessToken, idToken: session?.idToken });
  });

  it('Cookie thật có __Host-, Secure, HttpOnly, SameSite, không Domain', async () => {
    const real = handlers({ insecure: false }) as unknown as { cookie(kind: string, value: string): string };
    const cookie = real.cookie('session', 'x');
    expect(cookie).toMatch(/^__Host-unilib_web_session=x; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  });

  it('Không bị mượn làm bàn đạp dẫn sang trang khác', async () => {
    for (const evil of ['https://xau.example', '//xau.example', '/\\xau.example', '/\t/xau.example', 'javascript:alert(1)']) {
      const target = await new Browser().login(web, hostA, `?ve=${encodeURIComponent(evil)}`);
      expect(new URL(target).origin, evil).toBe(`http://${hostA}`);
    }
  });

  it('Kẻ xấu đưa mã đăng nhập của mình cho người khác thì không có tác dụng', async () => {
    const attacker = new Browser();
    const path = await attacker.start(web, hostA);
    const victim = new Browser();
    expect(await victim.finish(web, hostA, path)).toContain('dang-nhap=het-han'); // chưa bắt đầu
    await victim.start(web, hostA);
    expect(await victim.finish(web, hostA, path)).toContain('dang-nhap=loi'); // sai state
    expect(await victim.session(web, hostA)).toBeNull();
  });

  it('Mã đăng nhập đúng nhưng state bị sửa thì từ chối', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = new Browser();
    const path = await browser.start(web, hostA);
    expect(await browser.finish(web, hostA, path.replace(/state=[^&]+/, 'state=khac'))).toContain('dang-nhap=loi');
  });

  it('Địa chỉ quay về chỉ dùng được một lần', async () => {
    const browser = new Browser();
    const path = await browser.start(web, hostA);
    const copy = new Browser();
    copy.jar.set(hostA, new Map(browser.jar.get(hostA)));
    await browser.finish(web, hostA, path);
    expect(await copy.finish(web, hostA, path)).toContain('dang-nhap=het-han');
  });

  it('ID token sai (nonce, aud, iss) hoặc API không nối được thì không mở phiên', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const change of [{ nonce: 'khac' }, { aud: 'b_web' }, { iss: 'https://la.example' }]) {
      idp.tamper = (claims, kind) => (kind === 'id' ? { ...claims, ...change } : claims);
      const browser = new Browser();
      expect(await browser.login(web, hostA), JSON.stringify(change)).toContain('dang-nhap=loi');
      expect(await browser.session(web, hostA)).toBeNull();
    }
    idp.tamper = null;
    link.mockRejectedValueOnce(new Error('API hỏng'));
    const browser = new Browser();
    expect(await browser.login(web, hostA)).toContain('dang-nhap=loi');
    expect(await browser.session(web, hostA)).toBeNull();
  });

  it('Máy chủ định danh hỏng thì đưa về trang chủ kèm thông báo, không hiện trang lỗi', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = handlers({
      tenantOf: async () => ({ ...(tenants[hostA] as AuthTenant), issuer: 'http://127.0.0.1:9/oauth2/token' }),
    });
    const reply = await broken.login(new Browser().request(hostA, '/api/auth/login'));
    expect(reply.headers.get('location')).toBe(`http://${hostA}/?dang-nhap=loi`);
  });

  it('Ứng dụng quản trị bắt buộc bước xác thực thứ hai', async () => {
    const admin = handlers({
      app: 'admin',
      tenantOf: async () => ({
        ...(tenants[hostA] as AuthTenant), clientId: 'a_admin', clientSecret: 'bi-mat-c', secondFactors: ['totp'],
      }),
    });
    const browser = new Browser();
    expect(await browser.login(admin, hostA)).toContain('dang-nhap=thieu-buoc-hai');
    expect(await browser.session(admin, hostA)).toBeNull();
    idp.user = { sub: randomUUID(), amr: ['BasicAuthenticator', 'totp'] };
    await browser.login(admin, hostA);
    expect(await browser.session(admin, hostA)).not.toBeNull();
  });
});

describe('Phiên của trường này ở trường khác', () => {
  it('Chép nguyên cookie sang tên miền trường khác: không vào được', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    expect(await web.session(hostA, browser.cookies(hostA))).not.toBeNull();
    expect(await web.session(hostB, browser.cookies(hostA))).toBeNull();
    expect(await web.session('la.example', browser.cookies(hostA))).toBeNull();
  });

  it('Bắt đầu đăng nhập ở trường A, kết thúc ở trường B: bị từ chối', async () => {
    const browser = new Browser();
    const path = await browser.start(web, hostA);
    browser.jar.set(hostB, new Map(browser.jar.get(hostA)));
    expect(await browser.finish(web, hostB, path)).toContain('dang-nhap=het-han');
  });

  it('Phiên cổng bạn đọc không dùng được cho ứng dụng quản trị', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const cookie = browser.cookies(hostA).replace('unilib_web', 'unilib_admin');
    expect(await handlers({ app: 'admin' }).session(hostA, cookie)).toBeNull();
  });

  it('Đăng xuất từ xa ở trường A không đụng tới trường B, dù cùng một người', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    await browser.login(web, hostB);
    const sub = idp.user?.sub as string;
    const post = (host: string, token: string) =>
      web.backchannelLogout(new Request('http://10.0.0.5/', {
        method: 'POST', headers: { host }, body: new URLSearchParams({ logout_token: token }),
      }));
    expect((await post(hostB, await idp.logoutToken('a_web', { sub }))).status).toBe(400); // token của A gửi sang B
    expect((await post(hostA, await idp.logoutToken('a_web', { sub }))).status).toBe(200);
    expect(await browser.session(web, hostA)).toBeNull();
    expect(await browser.session(web, hostB)).not.toBeNull();
  });
});

describe('Đăng xuất', () => {
  const post = (token: string) =>
    web.backchannelLogout(new Request('http://10.0.0.5/', {
      method: 'POST', headers: { host: hostA }, body: new URLSearchParams({ logout_token: token }),
    }));

  it('Từ trang: xoá phiên, đi tiếp tới trang đăng xuất của máy chủ định danh; trang lạ gửi tới thì chặn', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const out = (origin: string) =>
      web.logout(browser.request(hostA, '/api/auth/logout', { method: 'POST', headers: { origin } }));
    expect((await out('https://xau.example')).status).toBe(403);
    expect(await browser.session(web, hostA)).not.toBeNull();
    const cookies = browser.cookies(hostA);
    const reply = await out(`http://${hostA}`);
    expect(reply.headers.get('location')).toContain('/oidc/logout?');
    expect(await web.session(hostA, cookies)).toBeNull(); // giữ lại cookie cũ cũng vô ích
  });

  it('Từ xa theo sid: chỉ mất đúng phiên đó', async () => {
    const [laptop, phone] = [new Browser(), new Browser()];
    await laptop.login(web, hostA);
    await phone.login(web, hostA);
    const sid = (await laptop.session(web, hostA))?.sid as string;
    expect((await post(await idp.logoutToken('a_web', { sid, sub: idp.user?.sub }))).status).toBe(200);
    expect(await laptop.session(web, hostA)).toBeNull();
    expect(await phone.session(web, hostA)).not.toBeNull();
  });

  it('Từ chối logout token giả, cũ, phát lại, hoặc loại token khác', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const { sid, idToken, accessToken, sub } = (await browser.session(web, hostA))!;
    const claims = { sid: sid as string, sub };
    const old = Math.floor(Date.now() / 1000) - 3600;
    const other = await TestIdp.start({});
    const bad = {
      rác: 'abc',
      'ID token': idToken,
      'access token': accessToken,
      'có nonce': await idp.logoutToken('a_web', { ...claims, nonce: 'n' }),
      'không phải sự kiện đăng xuất': await idp.logoutToken('a_web', { ...claims, events: { khac: {} } }),
      cũ: await idp.logoutToken('a_web', { ...claims, iat: old }),
      'thiếu sid và sub': await idp.logoutToken('a_web', {}),
      'khoá khác': await other.logoutToken('a_web', { ...claims, iss: idp.issuer }),
    };
    await other.stop();
    for (const [name, token] of Object.entries(bad)) expect((await post(token)).status, name).toBe(400);
    expect(await browser.session(web, hostA)).not.toBeNull();
    const once = await idp.logoutToken('a_web', { sub: 'nguoi-khac' });
    expect([(await post(once)).status, (await post(once)).status]).toEqual([200, 400]);
  });
});

describe('Làm mới token', () => {
  it('20 yêu cầu cùng lúc khi token sắp hết hạn: chỉ làm mới một lần, tất cả đều vào được', async () => {
    idp.accessTokenTtl = 10; // dưới ngưỡng 30 giây nên luôn cần làm mới
    const browser = new Browser();
    await browser.login(web, hostA);
    idp.accessTokenTtl = 300;
    idp.refreshDelayMs = 200;
    const sessions = await Promise.all(Array.from({ length: 20 }, () => browser.session(web, hostA)));
    expect(new Set(sessions.map((s) => s?.accessToken)).size).toBe(1);
    expect(sessions[0]).not.toBeNull();
    expect(idp.refreshCalls).toBe(1);
  });

  it('Tài khoản bị khoá ở máy chủ định danh: phiên mất khi làm mới', async () => {
    idp.accessTokenTtl = 10;
    const browser = new Browser();
    await browser.login(web, hostA);
    idp.locked.add(idp.user?.sub as string);
    expect(await browser.session(web, hostA)).toBeNull();
    idp.locked.clear();
    expect(await browser.session(web, hostA)).toBeNull();
  });

  it('Đăng xuất từ xa đúng lúc đang làm mới: phiên không sống lại', async () => {
    idp.accessTokenTtl = 10;
    const browser = new Browser();
    await browser.login(web, hostA);
    idp.refreshDelayMs = 300;
    const pending = browser.session(web, hostA);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await new SessionStore(store, 'web').destroyBy(`a-${run}`, 'sub', idp.user?.sub as string);
    expect(await pending).toBeNull();
    expect(await browser.session(web, hostA)).toBeNull();
  });

  it('Quá 12 giờ phải đăng nhập lại, dù vẫn đang dùng', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 12 * 3600_000 + 1000);
    expect(await browser.session(web, hostA)).toBeNull();
  });
});

describe('Lưu trữ', () => {
  it('Đọc trộm Valkey không thấy token, mã phiên hay mã người dùng', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const session = (await browser.session(web, hostA))!;
    const id = browser.cookies(hostA).split('=')[1] as string;
    const keys = await raw.keys(`t:a-${run}:*`);
    const strings = await Promise.all(
      keys.map(async (key) => ((await raw.type(key)) === 'set' ? (await raw.smembers(key)).join() : await raw.get(key))),
    );
    const dump = [...keys, ...strings].join('\n');
    for (const secret of [id, session.accessToken, session.refreshToken as string, session.idToken, session.sub]) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain(Buffer.from(secret).toString('base64').slice(0, 40));
    }
  });

  it('Đăng nhập lại thì cấp mã phiên mới và bỏ phiên cũ; khoá nào cũng có hạn', async () => {
    const browser = new Browser();
    await browser.login(web, hostA);
    const first = browser.cookies(hostA);
    const count = (await sessionKeys(`a-${run}`)).length;
    await browser.login(web, hostA);
    expect(browser.cookies(hostA)).not.toBe(first);
    expect(await web.session(hostA, first)).toBeNull();
    expect((await sessionKeys(`a-${run}`)).length).toBe(count);
    for (const key of await raw.keys(`t:a-${run}:*`)) expect(await raw.ttl(key), key).toBeGreaterThan(0);
  });
});
