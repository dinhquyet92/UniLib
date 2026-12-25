import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Acquisitions } from '../src/modules/acquisition/public/spend.js';
import { currentYear } from '../src/modules/acquisition/acquisitions.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let staff: string;
let outsider: string;
const year = currentYear();

async function person(school: School, role: string | null) {
  const code = `bs${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, 'admin');
}
async function call(token: string, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, school = a) {
  const reply = await app.inject({ method, url: `/v1/acquisitions${path}`, headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const request = async (more: object = {}) => {
  const reply = await call(staff, 'POST', '/requests', { unitCode: 'CNTT', title: `Sách ${randomUUID()}`, quantity: 2, unitPrice: 100_000, ...more });
  expect(reply.status).toBe(201);
  return reply.body.id as string;
};
const post = (id: string, action: string, body: object = {}) => call(staff, 'POST', `/requests/${id}/${action}`, body);
const budget = (amount: number) => call(staff, 'PUT', `/budgets/CNTT/${year}`, { amount });
const spend = async () => (await call(staff, 'GET', '')).body.spend.find((s: { unitCode: string }) => s.unitCode === 'CNTT');

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'mua');
  b = await createSchool(admin, 'muab');
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'admin', true, now())`, [school.id, `admin.${school.slug}.example`]);
    await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES ($1, 'CNTT', '{"vi":"Công nghệ thông tin"}')`, [school.id]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  staff = await person(a, 'acquisitions');
  outsider = await person(a, 'circulation_manager');
});
afterAll(async () => {
  await app?.close();
  await idp.stop();
  await admin.end();
});

describe('Mua bổ sung', () => {
  it('cần vai trò, và cờ tắt thì không ghi được', async () => {
    expect((await call(outsider, 'GET', '')).status).toBe(403);
    expect((await call(staff, 'GET', '')).body.enabled).toBe(false);
    const off = await budget(1);
    expect([off.status, off.body.code]).toEqual([409, 'feature_off']);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'acquisitions', true)`, [a.id]);
  });

  it('chặn duyệt khi chưa có ngân sách hoặc vượt ngân sách, kể cả hai người duyệt cùng lúc', async () => {
    const [one, two] = [await request(), await request()];
    expect((await post(one, 'approve')).body.code).toBe('no_budget');
    expect((await budget(300_000)).status).toBe(200);
    const both = await Promise.all([post(one, 'approve'), post(two, 'approve')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('over_budget');
    expect(await spend()).toMatchObject({ budget: 300_000, committed: 200_000, spent: 0 });
    // Huỷ thì giải phóng cam kết.
    const approved = both[0]!.status === 200 ? one : two;
    expect((await post(approved, 'cancel')).status).toBe(200);
    expect((await spend()).committed).toBe(0);
  });

  it('đặt, nhận từng đợt, tạo đúng một biểu ghi nháp và phát sự kiện không có nhan đề', async () => {
    await budget(10_000_000);
    const id = await request({ title: 'Cấu trúc dữ liệu', authors: ['Lê An'], isbn: '978-604-0-00000-2' });
    expect((await post(id, 'receipts', { quantity: 1, unitPrice: 1 })).body.code).toBe('wrong_status');
    await post(id, 'approve');
    expect((await call(staff, 'POST', '/orders', { vendor: 'Nhà sách', requestIds: [id] })).status).toBe(201);
    const again = await call(staff, 'POST', '/orders', { vendor: 'Nhà sách', requestIds: [id] });
    expect([again.status, again.body.code]).toEqual([409, 'wrong_status']);

    const key = randomUUID();
    const first = await post(id, 'receipts', { quantity: 1, unitPrice: 120_000, requestKey: key });
    expect(first.body).toMatchObject({ status: 'ordered' });
    expect((await post(id, 'receipts', { quantity: 1, unitPrice: 120_000, requestKey: key })).body.instanceId).toBe(first.body.instanceId);
    expect((await post(id, 'receipts', { quantity: 2, unitPrice: 1, requestKey: key })).body.code).toBe('idempotency_mismatch');
    expect((await post(id, 'receipts', { quantity: 2, unitPrice: 1 })).status).toBe(422);
    expect((await post(id, 'receipts', { quantity: 1, unitPrice: 90_000 })).body).toMatchObject({ status: 'received', instanceId: first.body.instanceId });
    expect((await spend()).spent).toBe(210_000);

    const { rows } = await admin.query('SELECT visibility, title, (SELECT count(*)::int FROM catalog.item t WHERE t.instance_id = i.id) AS copies FROM catalog.instance i WHERE id = $1', [first.body.instanceId]);
    expect(rows).toEqual([{ visibility: 'staff', title: 'Cấu trúc dữ liệu', copies: 0 }]);
    const events = await admin.query(`SELECT data FROM platform.outbox WHERE tenant_id = $1 AND type = 'vn.edu.unilib.order.received.v1' ORDER BY data->>'amount'`, [a.id]);
    expect(events.rows.map((r) => r.data.amount)).toEqual([120_000, 90_000]);
    expect(JSON.stringify(events.rows)).not.toContain('Cấu trúc');

    // Cùng ISBN mua thêm thì gắn vào biểu ghi cũ.
    const more = await request({ isbn: '9786040000002', quantity: 1 });
    await post(more, 'approve');
    await call(staff, 'POST', '/orders', { vendor: 'Nhà sách', requestIds: [more] });
    expect((await post(more, 'receipts', { quantity: 1, unitPrice: 1 })).body.instanceId).toBe(first.body.instanceId);

    const totals = await app.get(TenantContext).run(a, () => app.get(Acquisitions, { strict: false }).spendByUnit(year));
    expect(totals.find((t) => t.unitCode === 'CNTT')!.spent).toBe(210_001);
  });

  it('gợi ý mua chỉ lấy câu từ 5 lượt không ra kết quả', async () => {
    const log = (query: string, times: number, results: number) => admin.query(
      `INSERT INTO discovery.search_log (tenant_id, query, results) SELECT $1, $2, $3 FROM generate_series(1, $4)`, [a.id, query, results, times]);
    await log('học máy', 6, 0);
    await log('hiếm', 4, 0);
    await log('có sẵn', 9, 3);
    expect((await call(staff, 'GET', '')).body.suggestions).toEqual([{ query: 'học máy', searches: 6, misses: 6 }]);
  });

  it('trường khác không thấy gì và không chạm được', async () => {
    const id = await request();
    const other = await person(b, 'acquisitions');
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'acquisitions', true)`, [b.id]);
    const view = await call(other, 'GET', '', undefined, b);
    expect([view.body.requests, view.body.orders, view.body.spend]).toEqual([[], [], []]);
    expect((await call(other, 'POST', `/requests/${id}/approve`, {}, b)).status).toBe(404);
  });
});
