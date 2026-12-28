// Giới hạn tốc độ (docs/dac-ta/api-cong-khai.md, mục 3.4 và 6).
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Enforcer } from '../src/modules/rate-limit/public.js';
import { MemoryLimiter, ValkeyLimiter } from '../src/modules/rate-limit/limiter.js';
import { createSchool, type School } from './schools.js';

const VALKEY = process.env.TEST_VALKEY_URL ?? 'redis://127.0.0.1:6379';
const GATEWAY_KEY = 'k'.repeat(40);
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let n = 0;

/** Mỗi tình huống một trường riêng, vì cấu hình được nhớ 60 giây. */
async function school(setup: { mode?: string; ceiling?: number; rules?: [string, string | null, string | null, number, number][] } = {}): Promise<School> {
  const s = await createSchool(admin, `rl${++n}`);
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [s.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  if (setup.mode) await admin.query(`INSERT INTO platform.rate_limit_setting (tenant_id, mode) VALUES ($1, $2)`, [s.id, setup.mode]);
  if (setup.ceiling) await admin.query(`UPDATE tenancy.tenant SET requests_per_s = $2 WHERE id = $1`, [s.id, setup.ceiling]);
  for (const [kind, network, client, per, burst] of setup.rules ?? []) {
    await admin.query(`INSERT INTO platform.rate_limit_rule (tenant_id, kind, network, client_id, per_second, burst) VALUES ($1, $2, $3, $4, $5, $6)`, [s.id, kind, network, client, per, burst]);
  }
  return s;
}
const hit = (s: School, url: string, remoteAddress: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, remoteAddress, headers: { host: s.host, ...headers } });
const statuses = async (s: School, url: string, ip: string, times: number) => {
  const out: number[] = [];
  for (let i = 0; i < times; i++) out.push((await hit(s, url, ip)).statusCode);
  return out;
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: GATEWAY_KEY, VALKEY_URL: VALKEY, RATE_LIMIT_SALT: 'thu-nghiem-0123456' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  delete process.env.VALKEY_URL;
});

describe('chế độ', () => {
  it('mặc định observe: vượt hạn mức vẫn qua, nhưng được đếm', async () => {
    const s = await school({ rules: [['ip', null, null, 1, 1]] });
    expect(await statuses(s, '/v1/search?q=a', '203.0.113.1', 6)).toEqual([200, 200, 200, 200, 200, 200]);
    const exceeded = await app.get(Enforcer, { strict: false }).limiter.exceeded(s.id);
    expect(exceeded.ip).toBeGreaterThanOrEqual(5); // đáng lẽ bị chặn 5 lần
  });

  it('off không đếm, không chặn', async () => {
    const s = await school({ mode: 'off', rules: [['ip', null, null, 1, 1]] });
    expect(await statuses(s, '/v1/search?q=a', '203.0.113.2', 4)).toEqual([200, 200, 200, 200]);
  });

  it('enforce: 429 problem+json có Retry-After, không cache; healthz luôn qua', async () => {
    const s = await school({ mode: 'enforce', rules: [['ip', null, null, 1, 2]] });
    const codes = await statuses(s, '/v1/search?q=a', '203.0.113.3', 4);
    expect(codes.slice(0, 2)).toEqual([200, 200]);
    expect(codes.slice(2)).toEqual([429, 429]);
    const blocked = await hit(s, '/v1/search?q=a', '203.0.113.3');
    expect(blocked.headers['content-type']).toContain('application/problem+json');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(blocked.headers['cache-control']).toBe('no-store');
    expect(blocked.json()).toMatchObject({ status: 429, code: 'rate_limited', statusCode: 429, type: 'urn:unilib:error:rate_limited' });
    expect(blocked.json().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await hit(s, '/healthz', '203.0.113.3')).statusCode).toBe(200);
    expect((await hit(s, '/v1/search?q=a', '203.0.113.99')).statusCode).toBe(200); // IP khác có thùng riêng
  });

  it('một IP dội không làm cạn phần của cả trường', async () => {
    const s = await school({ mode: 'enforce', ceiling: 1, rules: [['ip', null, null, 1, 1]] }); // trường: burst 2
    expect(await statuses(s, '/v1/search?q=a', '203.0.113.4', 1)).toEqual([200]);
    const flood = await statuses(s, '/v1/search?q=a', '203.0.113.4', 20);
    expect(flood.every((code) => code === 429)).toBe(true);
    // 20 lượt bị chặn ở thùng IP không được trừ vào thùng trường: người khác vẫn còn token.
    expect((await hit(s, '/v1/search?q=a', '203.0.113.12')).statusCode).toBe(200);
  });

  it('không xác định được IP: bỏ thùng IP, vẫn tính thùng trường', async () => {
    const s = await school({ mode: 'enforce', ceiling: 1, rules: [['ip', null, null, 1, 1]] });
    const out: number[] = [];
    for (let i = 0; i < 4; i++) out.push((await app.inject({ method: 'GET', url: '/v1/search?q=a', headers: { host: s.host }, remoteAddress: 'khong-phai-ip' })).statusCode);
    expect(out).toEqual([200, 200, 429, 429]); // chỉ trần trường (1/giây, burst 2)
  });
});

describe('LMS', () => {
  it('chưa khai dải LMS thì /server/* ở lại observe dù đã enforce', async () => {
    const s = await school({ mode: 'enforce', rules: [['ip', null, null, 1, 1]] });
    expect(await statuses(s, '/server/api', '203.0.113.5', 5)).not.toContain(429);
    expect(await statuses(s, '/v1/search?q=a', '203.0.113.6', 4)).toContain(429);
  });

  it('LMS đã khai có thùng riêng, không trừ trường; canDownload và tải tệp không bao giờ bị 429', async () => {
    const s = await school({ mode: 'enforce', ceiling: 1, rules: [['lms', '198.51.100.0/24', null, 1, 2]] });
    const lms = '198.51.100.7';
    const codes = await statuses(s, '/server/api', lms, 6);
    expect(codes.slice(0, 2)).not.toContain(429);
    expect(codes.slice(2)).toEqual([429, 429, 429, 429]);
    const authz = await statuses(s, '/server/api/authz/authorizations/search/object?feature=canDownload', lms, 6);
    expect(authz).not.toContain(429);
    const content = await statuses(s, `/server/api/core/bitstreams/${randomUUID()}/content`, lms, 6);
    expect(content).not.toContain(429);
    // Trường vẫn còn nguyên thùng cho người khác (LMS không trừ vào trường).
    expect((await hit(s, '/v1/search?q=a', '203.0.113.8')).statusCode).toBe(200);
  });
});

describe('miễn trừ và lớp 2', () => {
  it('media-gateway có khoá đúng thì qua; khoá sai thì vẫn bị tính', async () => {
    const s = await school({ mode: 'enforce', rules: [['ip', null, null, 1, 1]] });
    for (let i = 0; i < 5; i++) expect((await hit(s, '/v1/search?q=a', '203.0.113.9', { authorization: `Bearer ${GATEWAY_KEY}` })).statusCode).not.toBe(429);
    const wrong = [];
    for (let i = 0; i < 4; i++) wrong.push((await hit(s, '/v1/search?q=a', '203.0.113.10', { authorization: 'Bearer sai' })).statusCode);
    expect(wrong).toContain(429);
  });

  it('theo người: token hợp lệ có thùng riêng, hết thì 429 kèm Retry-After', async () => {
    const s = await school({ mode: 'enforce', rules: [['person', null, null, 1, 2]] });
    const code = `rl${randomUUID().slice(0, 8)}`;
    await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử')`, [s.id, code]);
    const token = await idp.accessToken(code, 'web', { aut: 'APPLICATION_USER' });
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await hit(s, '/v1/me', '203.0.113.11', { authorization: `Bearer ${token}` }));
    expect(out.map((r) => r.statusCode)).toEqual([200, 200, 429, 429]);
    expect(out[2]?.headers['retry-after']).toBeDefined();
    expect(out[2]?.json()).toMatchObject({ code: 'rate_limited', status: 429 });
  });
});

describe('bộ đếm', () => {
  const take = (limiter: MemoryLimiter | ValkeyLimiter, key: string, per = 1, burst = 3) => limiter.take({ key, perSecond: per, burst });

  it('thùng token trong RAM: hết thì chờ, đủ thời gian thì đầy lại', async () => {
    let t = 1_000_000;
    const limiter = new MemoryLimiter(100, () => t);
    expect(await Promise.all([1, 2, 3, 4].map(() => take(limiter, 'k')))).toMatchObject([{ allowed: true }, { allowed: true }, { allowed: true }, { allowed: false, retryAfter: 1 }]);
    t += 1_000;
    expect((await take(limiter, 'k')).allowed).toBe(true);
  });

  it('thùng có trần số lượng, khoá cũ nhất bị bỏ', async () => {
    const limiter = new MemoryLimiter(2);
    for (const key of ['a', 'b', 'c']) await take(limiter, key);
    expect((await take(limiter, 'a')).remaining).toBe(2); // 'a' đã bị bỏ nên bắt đầu lại từ đầy
  });

  it('hai instance dùng chung một bộ đếm Valkey', async () => {
    const [x, y] = [new ValkeyLimiter(VALKEY), new ValkeyLimiter(VALKEY)];
    const key = `rl:{test}:${randomUUID()}`;
    const verdicts = [await take(x, key, 1, 3), await take(y, key, 1, 3), await take(x, key, 1, 3), await take(y, key, 1, 3)];
    expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, false]);
    expect(verdicts[3]?.retryAfter).toBeGreaterThanOrEqual(1);
    await Promise.all([x.close(), y.close()]);
  });

  it('Valkey hỏng vẫn phục vụ bằng bộ đếm riêng, rồi ngắt mạch', async () => {
    const down = new ValkeyLimiter('redis://127.0.0.1:1');
    const out = [];
    for (let i = 0; i < 6; i++) out.push((await take(down, 'k', 1, 2)).allowed);
    expect(out.slice(0, 2)).toEqual([true, true]); // không bị chặn vì lỗi hạ tầng, hạn mức vẫn áp bằng RAM
    expect(out.slice(2)).toEqual([false, false, false, false]);
    expect(down.healthy).toBe(false);
    await down.close();
  });
});

describe('API cấu hình', () => {
  async function staff(s: School, ...roles: string[]) {
    const code = `ad${randomUUID().slice(0, 8)}`;
    const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Quản trị API') RETURNING id`, [s.id, code]);
    for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [s.id, id, role]);
    return idp.accessToken(code, 'admin', { aut: 'APPLICATION_USER' });
  }
  const call = (s: School, token: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object, ifMatch?: string) =>
    app.inject({ method, url: `/v1/rate-limit${url}`, remoteAddress: '203.0.113.50', headers: { host: s.host, authorization: `Bearer ${token}`, ...(ifMatch !== undefined && { 'if-match': ifMatch }) }, ...(payload && { payload }) });

  it('chỉ vai trò api_admin; tenant_admin không vào được', async () => {
    const s = await school({ ceiling: 100 });
    expect((await call(s, await staff(s, 'tenant_admin'), 'GET', '')).statusCode).toBe(403);
    expect((await call(s, await staff(s, 'api_admin'), 'GET', '')).statusCode).toBe(200);
  });

  it('If-Match: thiếu 428, lệch 412, đúng thì tăng phiên bản; có ETag', async () => {
    const s = await school({ ceiling: 100 });
    const token = await staff(s, 'api_admin');
    const view = await call(s, token, 'GET', '');
    expect(view.headers.etag).toBe('"0"');
    expect(view.json()).toMatchObject({ mode: 'observe', version: 0, ceiling: { perSecond: 100, burst: 200 } });
    expect((await call(s, token, 'PUT', '/mode', { mode: 'enforce' })).statusCode).toBe(428);
    expect((await call(s, token, 'PUT', '/mode', { mode: 'enforce' }, '"7"')).statusCode).toBe(412);
    const ok = await call(s, token, 'PUT', '/mode', { mode: 'enforce' }, '"0"');
    expect(ok.json()).toEqual({ version: 1 });
    expect((await call(s, token, 'PUT', '/mode', { mode: 'observe' }, '"0"')).statusCode).toBe(412); // người khác đã sửa
    expect((await call(s, token, 'GET', '')).json()).toMatchObject({ mode: 'enforce', version: 1 });
    expect((await call(s, token, 'PUT', '/mode', { mode: 'chặn' }, '"1"')).statusCode).toBe(422);
    const { rows } = await admin.query(`SELECT detail FROM platform.audit_log WHERE tenant_id = $1 AND action = 'rate_limit.mode'`, [s.id]);
    expect(rows).toHaveLength(1);
  });

  it('thêm, sửa, xoá quy tắc; kiểm hợp lệ, chồng dải và trần', async () => {
    const s = await school({ ceiling: 100 });
    const token = await staff(s, 'api_admin');
    const lms = { kind: 'lms', network: '10.9.0.0/24', perSecond: 50, burst: 300, note: 'LMS' };
    expect((await call(s, token, 'POST', '/rules', { ...lms, network: 'khong' }, '"0"')).json().fields.network).toBeDefined();
    expect((await call(s, token, 'POST', '/rules', { ...lms, perSecond: 500 }, '"0"')).json().fields.perSecond).toMatch(/trần/);
    expect((await call(s, token, 'POST', '/rules', { ...lms, burst: 10 }, '"0"')).json().fields.burst).toBeDefined();
    expect((await call(s, token, 'POST', '/rules', lms, '"0"')).json()).toEqual({ version: 1 });
    const overlap = await call(s, token, 'POST', '/rules', { ...lms, network: '10.9.0.128/25' }, '"1"');
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().code).toBe('cidr_overlap');
    const view = (await call(s, token, 'GET', '')).json();
    expect(view.rules).toHaveLength(1);
    expect(view.hasLms).toBe(true);
    const id = view.rules[0].id;
    expect((await call(s, token, 'PUT', `/rules/${id}`, { ...lms, perSecond: 40 }, `"${view.version}"`)).json()).toEqual({ version: 2 });
    expect((await call(s, token, 'DELETE', `/rules/${id}`, undefined, '"2"')).statusCode).toBe(200);
    expect((await call(s, token, 'GET', '')).json().rules).toEqual([]);
  });
});
