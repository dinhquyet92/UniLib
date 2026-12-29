// Nhật ký thao tác: IP, access.denied, đăng nhập hỏng, xem và xuất (docs/dac-ta/api-cong-khai.md, mục 3.9).
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

const FAILURE_KEY = 'f'.repeat(40);
const PROXY = '203.0.113.99';
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let n = 0;

async function school(): Promise<School> {
  const s = await createSchool(admin, `au${++n}`);
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [s.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  return s;
}
async function staff(s: School, roles: string[], claims: Record<string, unknown> = {}) {
  const code = `ad${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người kiểm') RETURNING id`, [s.id, code]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [s.id, id, role]);
  return { id: id as string, token: await idp.accessToken(code, 'admin', { aut: 'APPLICATION_USER', ...claims }) };
}
const call = (s: School, token: string | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method, url, remoteAddress: '198.51.100.7', headers: { host: s.host, ...(token && { authorization: `Bearer ${token}` }), ...headers }, ...(payload && { payload }) });
const rows = async (s: School, where = 'true', ...values: unknown[]) =>
  (await admin.query(`SELECT action, resource, host(ip) AS ip, actor_kind AS kind, actor_id AS actor, detail FROM platform.audit_log WHERE tenant_id = $1 AND ${where} ORDER BY at, id`, [s.id, ...values])).rows;
const settle = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 40; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 50)); }
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', AUTH_FAILURE_KEY: FAILURE_KEY, STEP_UP: 'on', TRUSTED_PROXIES: PROXY, RATE_LIMIT_SALT: 'thu-nghiem-0123456' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  delete process.env.STEP_UP;
  delete process.env.TRUSTED_PROXIES;
});

describe('IP trong nhật ký', () => {
  it('thao tác của người ghi IP của yêu cầu; sau proxy tin cậy thì ghi IP bạn đọc', async () => {
    const s = await school();
    const { token, id } = await staff(s, ['api_admin']);
    const view = await call(s, token, 'GET', '/v1/rate-limit');
    await call(s, token, 'PUT', '/v1/rate-limit/mode', { mode: 'enforce' }, { 'if-match': `"${view.json().version}"` });
    const [first] = await rows(s, `action LIKE 'rate_limit%'`);
    expect(first).toMatchObject({ ip: '198.51.100.7', actor: id });
    const behind = await app.inject({ method: 'PUT', url: '/v1/rate-limit/mode', remoteAddress: PROXY, headers: { host: s.host, authorization: `Bearer ${token}`, 'if-match': '"1"', 'x-forwarded-for': '192.0.2.44' }, payload: { mode: 'observe' } });
    expect(behind.statusCode).toBe(200);
    expect((await rows(s, `action LIKE 'rate_limit%'`)).at(-1)?.ip).toBe('192.0.2.44');
  });
});

describe('access.denied', () => {
  it('ghi 403 của người đã đăng nhập, gộp trong 10 phút; 401 ẩn danh thì không ghi', async () => {
    const s = await school();
    const { token } = await staff(s, ['tenant_admin']);
    for (let i = 0; i < 3; i++) expect((await call(s, token, 'GET', '/v1/rate-limit')).statusCode).toBe(403);
    expect((await call(s, null, 'GET', '/v1/rate-limit')).statusCode).toBe(401);
    await settle(async () => (await rows(s, `action = 'access.denied'`)).length > 0);
    const found = await rows(s, `action = 'access.denied'`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: '/v1/rate-limit', ip: '198.51.100.7', detail: { method: 'GET', reason: 'forbidden' } });
    expect(JSON.stringify(found[0])).not.toMatch(/Bearer|eyJ/);
  });
});

describe('đăng nhập hỏng', () => {
  const failed = (s: School, key: string | null, payload: object, xff = '192.0.2.77') =>
    app.inject({ method: 'POST', url: '/v1/auth/failures', remoteAddress: PROXY, headers: { host: s.host, 'x-forwarded-for': xff, ...(key && { authorization: `Bearer ${key}` }) }, payload });

  it('cần khoá riêng; ghi lý do, ứng dụng, IP; gộp theo IP', async () => {
    const s = await school();
    expect((await failed(s, null, { app: 'web', reason: 'tu-choi' })).statusCode).toBe(403);
    expect((await failed(s, 'x'.repeat(40), { app: 'web', reason: 'tu-choi' })).statusCode).toBe(403);
    expect((await failed(s, FAILURE_KEY, { app: 'web', reason: 'nguyhiem<script>' })).statusCode).toBe(422);
    for (let i = 0; i < 3; i++) expect((await failed(s, FAILURE_KEY, { app: 'web', reason: 'tu-choi' })).statusCode).toBe(200);
    await failed(s, FAILURE_KEY, { app: 'web', reason: 'tu-choi' }, '192.0.2.78');
    const found = await rows(s, `action = 'auth.login_failed'`);
    expect(found.map((row) => row.ip)).toEqual(['192.0.2.77', '192.0.2.78']);
    expect(found[0]).toMatchObject({ resource: 'web', kind: 'system', detail: { reason: 'tu-choi' } });
  });
});

describe('xem và xuất', () => {
  const plant = async (s: School, count: number, action = 'test.action') => {
    await admin.query(
      `INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource, detail)
       SELECT $1, now() - (g || ' seconds')::interval, 'system', $2, 'r' || g, '{}' FROM generate_series(1, $3) g`, [s.id, action, count]);
  };
  const recent = () => new Date(Date.now() - 86_400_000).toISOString();

  it('chỉ auditor; tenant_admin không tự có quyền', async () => {
    const s = await school();
    expect((await call(s, (await staff(s, ['tenant_admin'])).token, 'GET', '/v1/audit')).statusCode).toBe(403);
    expect((await call(s, (await staff(s, ['auditor'])).token, 'GET', '/v1/audit')).statusCode).toBe(200);
  });

  it('phân trang bằng cursor có chữ ký, lọc theo hành động, không đọc được của trường khác', async () => {
    const [s, other] = [await school(), await school()];
    await plant(s, 7);
    await plant(s, 2, 'other.thing');
    await plant(other, 3);
    const { token } = await staff(s, ['auditor']);
    const url = `/v1/audit?action=${encodeURIComponent('test.*')}&from=${encodeURIComponent(recent())}&limit=3`;
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const res = await call(s, token, 'GET', cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      seen.push(...body.items.map((item: { resource: string }) => item.resource));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
    // đổi bộ lọc thì con trỏ cũ vô hiệu
    const first = (await call(s, token, 'GET', url)).json().nextCursor as string;
    expect((await call(s, token, 'GET', `${url}&resource=r1&cursor=${encodeURIComponent(first)}`)).statusCode).toBe(400);
    expect((await call(s, token, 'GET', `${url}&cursor=bay.bay`)).statusCode).toBe(400);
    expect((await call(s, token, 'GET', '/v1/audit?ip=khong-phai&from=x')).statusCode).toBe(422);
  });

  it('xem khoảng rộng tự ghi vào nhật ký; khoảng hẹp thì không', async () => {
    const s = await school();
    const { token } = await staff(s, ['auditor']);
    await call(s, token, 'GET', `/v1/audit?from=${encodeURIComponent(recent())}`);
    expect(await rows(s, `action = 'audit.view_wide'`)).toHaveLength(0);
    await call(s, token, 'GET', '/v1/audit');
    expect(await rows(s, `action = 'audit.view_wide'`)).toHaveLength(1);
  });

  it('xuất CSV: cần khoảng thời gian, đăng nhập lại gần đây, chống công thức, tự ghi nhật ký', async () => {
    const s = await school();
    await plant(s, 1, '=HYPERLINK("http://x")');
    const old = await staff(s, ['auditor'], { auth_time: Math.floor(Date.now() / 1000) - 3600 });
    const range = `from=${encodeURIComponent(recent())}&to=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`;
    const stale = await call(s, old.token, 'GET', `/v1/audit/export?${range}`);
    expect(stale.statusCode).toBe(401);
    expect(stale.json()).toMatchObject({ code: 'reauth_required' });

    const fresh = await staff(s, ['auditor'], { auth_time: Math.floor(Date.now() / 1000) - 60 });
    expect((await call(s, fresh.token, 'GET', '/v1/audit/export')).statusCode).toBe(422);
    const res = await call(s, fresh.token, 'GET', `/v1/audit/export?${range}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.body).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(res.body).not.toMatch(/(^|,)"=HYPERLINK/m);
    const [logged] = await rows(s, `action = 'audit.export'`);
    expect(logged).toMatchObject({ actor: fresh.id, detail: { rows: 1 } });
  });
});
