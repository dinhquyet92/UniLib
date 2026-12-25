// Token máy và API không nợ (docs/dac-ta/sis.md, mục 1 và 2). Hình dạng token chép từ WSO2 Identity Server 7.1.0 thật.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

const CLIENT = 'dao-tao';
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School; // chung máy chủ định danh với trường A
let keeper: string;

/** Như WSO2: sub, azp, aud, client_id đều là client id. */
const machineToken = (client = CLIENT, claims: object = {}) =>
  idp.accessToken(client, client, { aut: 'APPLICATION', scope: 'clearance:read', ...claims });

async function call(path: string, token: string | null, { school = a, method = 'GET', payload }: { school?: School; method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; payload?: object } = {}) {
  const reply = await app.inject({ method, url: path, headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }) }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null, headers: reply.headers, text: reply.body };
}
const ask = (token: string | null, code = 'SV1', school = a) => call(`/v1/patrons/${encodeURIComponent(code)}/clearance`, token, { school });

async function member(school: School, client: string, ...roles: string[]): Promise<string> {
  const code = `mc${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, code]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, client, { aut: 'APPLICATION_USER' });
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'maa'), await createSchool(admin, 'mab')];
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  keeper = await member(a, 'a-admin', 'sis_admin');
  expect((await call('/v1/sis/clients', keeper, { method: 'POST', payload: { clientId: CLIENT, name: 'Phần mềm đào tạo' } })).status).toBe(201);
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Hỏi không nợ bằng token máy', () => {
  it('Chỉ trả lời còn nợ hay không và số liệu, đọc thẳng từ sổ; không có tên người, tên sách', async () => {
    const before = await ask(await machineToken());
    expect(before.status, before.text).toBe(200);
    expect(before.headers['cache-control']).toBe('no-store');
    expect(before.body).toEqual({ personCode: 'SV1', clear: true, openLoans: 0, balance: 0, checkedAt: expect.stringMatching(/^\d{4}-.+Z$/) });

    const { rows: [person] } = await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id]);
    await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 15000)`, [a.id, person.id]);
    expect((await ask(await machineToken())).body).toMatchObject({ clear: false, openLoans: 0, balance: 15000 });
  });

  it('Mã không có, mã lạ: 404 unknown_patron, không phải "không nợ"', async () => {
    for (const code of ['KHONG-CO', 'x\u0000y', '../me', 'a'.repeat(90)]) {
      const reply = await ask(await machineToken(), code);
      expect(reply.status, code).toBe(404);
      expect(reply.body.code, code).toBe('unknown_patron');
    }
  });

  it('Trường khác chung máy chủ định danh: chưa khai máy đó thì bị chặn', async () => {
    expect((await ask(await machineToken(), 'SV1', b)).status).toBe(403);
  });

  it('Máy chủ định danh không có claim aut: nhận khi sub là client id', async () => {
    expect((await ask(await machineToken(CLIENT, { aut: undefined }))).status).toBe(200);
    expect((await ask(await machineToken(CLIENT, { aut: undefined, sub: randomUUID() }))).status).toBe(401);
  });

  it('Thiếu scope ở token, máy chưa khai: 403. Token của người, ID token, sai aud, ứng dụng của UniLib, hết hạn: 401', async () => {
    expect((await ask(await machineToken(CLIENT, { scope: undefined }))).status).toBe(403);
    expect((await ask(await machineToken(CLIENT, { scope: 'clearance:read-all openid' }))).status).toBe(403);
    expect((await ask(await machineToken('may-la'))).status).toBe(403);
    const now = Math.floor(Date.now() / 1000);
    const bad: Record<string, string | null> = {
      'không có token': null,
      // Sinh viên đăng nhập vào chính phần mềm đào tạo: cùng azp, cùng aud, có cả scope.
      'người dùng của phần mềm đào tạo': await machineToken(CLIENT, { sub: randomUUID(), aut: 'APPLICATION_USER' }),
      'người dùng của cổng bạn đọc': await idp.accessToken(randomUUID(), 'a-web', { aut: 'APPLICATION_USER', scope: 'clearance:read' }),
      'quản lý đồng bộ': keeper,
      'aud của ứng dụng khác': await machineToken(CLIENT, { aud: 'khac' }),
      'azp khác client_id': await machineToken(CLIENT, { azp: 'khac', aud: [CLIENT, 'khac'] }),
      'cổng bạn đọc tự xin cho mình': await machineToken('a-web'),
      'ứng dụng quản trị tự xin cho mình': await machineToken('a-admin'),
      'ID token': await idp.sign({ sub: CLIENT, aud: CLIENT, azp: CLIENT, client_id: CLIENT, aut: 'APPLICATION', scope: 'clearance:read' }, 'JWT'),
      'hết hạn': await idp.sign({ sub: CLIENT, aud: CLIENT, client_id: CLIENT, aut: 'APPLICATION', scope: 'clearance:read', exp: now - 60 }, 'at+jwt'),
    };
    for (const [name, token] of Object.entries(bad)) expect((await ask(token)).status, name).toBe(401);
  });

  it('Token máy không dùng được như token người, kể cả khi ứng dụng của UniLib tự xin', async () => {
    // Có cả hồ sơ mang đúng sub đó: vẫn không thành người.
    await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, 'GIA', 'a-admin', 'Giả')`, [a.id]);
    for (const token of [
      await machineToken(), await machineToken('a-web'), await machineToken('a-admin'), await machineToken('a-web', { aut: undefined }),
      await machineToken('a-web', { sub: randomUUID() }),
    ]) {
      expect((await call('/v1/me', token)).status).toBe(401);
      expect((await call('/v1/sis/runs', token)).status).toBe(401);
    }
  });
});

describe('Khai máy', () => {
  it('Chỉ vai trò sis_admin; quản trị trường không tự có quyền này', async () => {
    expect((await call('/v1/sis/clients', await member(a, 'a-admin', 'tenant_admin'))).status).toBe(403);
    expect((await call('/v1/sis/clients', await member(a, 'a-web', 'sis_admin'))).status).toBe(403); // sai ứng dụng
    expect((await call('/v1/sis/clients', keeper)).status).toBe(200);
  });

  it('Báo lỗi theo mục; không nhận ứng dụng của UniLib; không khai trùng', async () => {
    const make = (payload: object) => call('/v1/sis/clients', keeper, { method: 'POST', payload });
    expect(Object.keys((await make({ clientId: 'có dấu', name: ' ' })).body.fields)).toEqual(['clientId', 'name']);
    expect((await make({ clientId: 'a-web', name: 'X' })).body.fields.clientId).toContain('UniLib');
    expect((await make({ clientId: CLIENT, name: 'X' })).status).toBe(409);
  });

  it('Tắt là chặn ngay, xoá là mất; ghi lần dùng gần nhất và nhật ký; không chạm được máy của phần khác', async () => {
    const { body: { id } } = await call('/v1/sis/clients', keeper, { method: 'POST', payload: { clientId: 'may-2', name: 'Máy 2' } });
    const token = await machineToken('may-2');
    const view = async () => (await call('/v1/sis/clients', keeper)).body.clients.find((one: { id: string }) => one.id === id);
    expect(await view()).toMatchObject({ clientId: 'may-2', name: 'Máy 2', enabled: true, lastUsedAt: null, scopes: ['clearance:read'] });
    expect((await ask(token)).status).toBe(200);
    expect((await view()).lastUsedAt).not.toBeNull();
    expect((await call(`/v1/sis/clients/${id}`, keeper, { method: 'PUT', payload: { name: 'Máy hai', enabled: false } })).status).toBe(200);
    expect((await ask(token)).status).toBe(403);
    expect((await call(`/v1/sis/clients/${id}`, keeper, { method: 'DELETE' })).status).toBe(200);
    expect(await view()).toBeUndefined();
    const { rows } = await admin.query('SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = $2 ORDER BY at, id', [a.id, id]);
    expect(rows.map(({ action }) => action)).toEqual(['created', 'updated', 'deleted'].map((what) => `iam.machine_client.${what}`));

    const { rows: [kiosk] } = await admin.query(`INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes) VALUES ($1, 'tram', 'Trạm', '{sip:session}') RETURNING id`, [a.id]);
    expect((await call('/v1/sis/clients', keeper)).body.clients.map((one: { clientId: string }) => one.clientId)).not.toContain('tram');
    expect((await call(`/v1/sis/clients/${kiosk.id}`, keeper, { method: 'DELETE' })).status).toBe(404);
    expect((await ask(await machineToken('tram'))).status).toBe(403); // token có scope nhưng dòng khai thì không
  });
});
