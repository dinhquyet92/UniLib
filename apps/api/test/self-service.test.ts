// API cho cầu nối SIP2 và khai trạm (docs/dac-ta/inventory.md, mục 2). Token máy đã kiểm kỹ ở machine.test.ts.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let main: string;
let second: string;
let manager: string;
let desk: string;

const kioskToken = (client = 'tram-1', scope = 'sip:session') => idp.accessToken(client, client, { aut: 'APPLICATION', scope });

async function call(path: string, token: string, payload?: object, { school = a, method }: { school?: School; method?: 'GET' | 'POST' | 'PUT' | 'DELETE' } = {}) {
  const reply = await app.inject({
    method: method ?? (payload ? 'POST' : 'GET'), url: path,
    headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }),
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null, headers: reply.headers };
}
const kiosk = async (path: string, body?: object, client = 'tram-1') => call(`/v1/self-service/${path}`, await kioskToken(client), body);
const lend = async (patron: string, barcode: string, key: string = randomUUID(), client = 'tram-1') => kiosk('checkout', { patron, barcode, key }, client);

async function reader(name = 'Bạn đọc') {
  const code = `SV${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, $2, $3) RETURNING id`, [a.id, code, name]);
  await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'undergraduate', '[2020-01-01,2100-01-01)')`, [a.id, id]);
  return { id: id as string, code };
}
async function book(library = main, rfid: string | null = null) {
  const { rows: [{ id }] } = await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', 'Giải tích 1', 'staff') RETURNING id`, [a.id]);
  const barcode = `BC-${randomUUID().slice(0, 12)}`;
  await admin.query('INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, rfid_uid) VALUES ($1, $2, $3, $4, $5)', [a.id, id, library, barcode, rfid]);
  return { barcode, instanceId: id as string };
}
async function staff(...roles: string[]) {
  const code = `tv${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Thủ thư') RETURNING id`, [a.id, code]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [a.id, id, role]);
  return idp.accessToken(code, 'a-admin', { aut: 'APPLICATION_USER' });
}
const feature = (on: boolean) => admin.query(
  `INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'self_service', $2)
   ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`, [a.id, on]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'ssa'), await createSchool(admin, 'ssb')];
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  await admin.query(`INSERT INTO circulation.rule (tenant_id, priority, max_loans, loan_days, max_renewals, fine_per_day) VALUES ($1, 10, 3, 14, 1, 2000)`, [a.id]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  await feature(true);
  manager = await staff('circulation_manager');
  desk = await staff('circulation_desk');
  for (const [clientId, libraryId] of [['tram-1', main], ['tram-2', second]]) {
    const made = await call('/v1/self-service/stations', manager, { clientId, name: clientId, libraryId });
    expect(made.status).toBe(201);
  }
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Khai trạm', () => {
  it('Chỉ quản lý mượn trả; bắt buộc chọn cơ sở có thật của trường', async () => {
    expect((await call('/v1/self-service/stations', desk)).status).toBe(403);
    const list = await call('/v1/self-service/stations', manager);
    expect(list.body.stations.map((s: { clientId: string }) => s.clientId)).toEqual(['tram-1', 'tram-2']);
    for (const libraryId of [undefined, 'x', randomUUID()]) {
      const reply = await call('/v1/self-service/stations', manager, { clientId: 'tram-x', name: 'x', libraryId });
      expect(reply.status).toBe(422);
      expect(reply.body.fields.libraryId).toBeDefined();
    }
  });

  it('Không thấy và không sửa được máy hỏi không nợ', async () => {
    const { rows: [{ id }] } = await admin.query(
      `INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes) VALUES ($1, 'dao-tao', 'Đào tạo', '{clearance:read}') RETURNING id`, [a.id]);
    expect((await call('/v1/self-service/stations', manager)).body.stations).toHaveLength(2);
    expect((await call(`/v1/self-service/stations/${id}`, manager, undefined, { method: 'DELETE' })).status).toBe(404);
    expect((await call('/v1/self-service/session', await kioskToken('dao-tao'))).status).toBe(403);
  });
});

describe('Trạm', () => {
  it('Chỉ token máy có scope sip:session của máy đã khai ở đúng trường; người không gọi được', async () => {
    const ok = await kiosk('session');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ station: 'tram-1', library: { id: main, name: 'x' } });
    expect(ok.headers['cache-control']).toBe('no-store');
    expect((await call('/v1/self-service/session', desk)).status).toBe(401);
    expect((await call('/v1/self-service/session', manager)).status).toBe(401);
    expect((await call('/v1/self-service/session', await kioskToken('tram-1', 'clearance:read'))).status).toBe(403);
    expect((await call('/v1/self-service/session', await kioskToken(), undefined, { school: b })).status).toBe(403);
    expect((await call('/v1/circulation/libraries', await kioskToken())).status).toBe(401);
  });

  it('Cờ self_service tắt thì từ chối mọi việc; máy chưa gắn cơ sở cũng vậy', async () => {
    await feature(false);
    try {
      for (const reply of [await kiosk('session'), await lend('SV1', 'BC1'), await kiosk('checkin', { barcode: 'BC1', key: 'k' })]) {
        expect(reply.status).toBe(403);
        expect(reply.body.code).toBe('feature_off');
      }
    } finally {
      await feature(true);
    }
    await admin.query(`INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes) VALUES ($1, 'tram-0', 'x', '{sip:session}')`, [a.id]);
    expect((await kiosk('session', undefined, 'tram-0')).body.code).toBe('no_library');
  });

  it('Tra bạn đọc: tên, lý do chặn, số lượng; không có tên sách, email', async () => {
    const me = await reader('Trần Văn Đọc');
    await lend(me.code, (await book()).barcode);
    await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 4000)`, [a.id, me.id]);
    const reply = await kiosk('patrons/lookup', { code: me.code });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      code: me.code, name: 'Trần Văn Đọc', blocks: [{ code: 'has_debt', message: expect.any(String) }],
      openLoans: 1, overdueLoans: 0, holdsReady: 0, holdsWaiting: 0, balance: 4000,
    });
    for (const code of ['KHONG-CO', 'x\u0000']) {
      const missing = await kiosk('patrons/lookup', { code });
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('unknown_patron');
    }
  });

  it('Tra sách theo mã vạch hoặc UID thẻ RFID', async () => {
    const rfid = `E004${randomUUID().slice(0, 12)}`;
    const { barcode } = await book(main, rfid);
    for (const code of [barcode, rfid]) {
      expect((await kiosk('items/lookup', { barcode: code })).body).toMatchObject({ barcode: code, title: 'Giải tích 1', state: 'available', here: true, dueAt: null });
    }
    await lend((await reader()).code, rfid);
    expect((await kiosk('items/lookup', { barcode })).body).toMatchObject({ state: 'on_loan', dueAt: expect.any(String) });
    expect((await kiosk('items/lookup', { barcode }, 'tram-2')).body.here).toBe(false);
    expect((await kiosk('items/lookup', { barcode: 'KHONG-CO' })).body.code).toBe('unknown_barcode');
  });

  it('Mượn qua trạm và qua quầy cho cùng hạn trả và cùng lý do từ chối', async () => {
    const [viaKiosk, viaDesk] = [await reader(), await reader()];
    const k = await lend(viaKiosk.code, (await book()).barcode);
    const d = await call('/v1/circulation/checkouts', desk, { personId: viaDesk.id, barcode: (await book()).barcode });
    expect([k.status, d.status]).toEqual([200, 201]);
    expect(new Date(k.body.dueAt).toDateString()).toBe(new Date(d.body.loan.dueAt).toDateString());

    for (const person of [viaKiosk, viaDesk]) {
      await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 9000)`, [a.id, person.id]);
    }
    const kRefused = await lend(viaKiosk.code, (await book()).barcode);
    const dRefused = await call('/v1/circulation/checkouts', desk, { personId: viaDesk.id, barcode: (await book()).barcode });
    const { traceId: _k, ...kBody } = kRefused.body; // traceId khác nhau theo từng yêu cầu
    const { traceId: _d, ...dBody } = dRefused.body;
    expect([kRefused.status, kBody]).toEqual([dRefused.status, dBody]);
    expect(kRefused.body.code).toBe('has_debt');
  });

  it('Gửi lại cùng khoá không mượn trùng, không gia hạn hai lần', async () => {
    const me = await reader();
    const { barcode } = await book();
    const key = randomUUID();
    const [one, two] = await Promise.all([lend(me.code, barcode, key), lend(me.code, barcode, key)]);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(one.body.loanId).toBe(two.body.loanId);
    const renewKey = randomUUID();
    const renew = () => kiosk('renew', { patron: me.code, barcode, key: renewKey });
    expect([(await renew()).status, (await renew()).status]).toEqual([200, 200]);
    const { rows } = await admin.query('SELECT renewals FROM circulation.loan WHERE person_id = $1', [me.id]);
    expect(rows).toEqual([{ renewals: 1 }]);
    expect((await kiosk('checkout', { patron: me.code, barcode, key: '' })).status).toBe(422);
  });

  it('Chỉ cho mượn sách của cơ sở đặt trạm; trả được sách cơ sở khác; không lộ tên người mượn', async () => {
    const me = await reader('Tên Riêng Tư');
    const { barcode } = await book(second);
    const wrong = await lend(me.code, barcode);
    expect([wrong.status, wrong.body.code]).toEqual([403, 'wrong_library']);
    expect((await lend(me.code, barcode, randomUUID(), 'tram-2')).status).toBe(200);
    const back = await kiosk('checkin', { barcode, key: randomUUID() });
    expect(back.body).toMatchObject({ returned: true, hold: null });
    expect(JSON.stringify(back.body)).not.toContain('Tên Riêng Tư');
    const again = await kiosk('checkin', { barcode, key: randomUUID() });
    expect(again.body.returned).toBe(false);
  });

  it('Trả cuốn có người đặt trước: báo nơi nhận, here theo cơ sở của trạm', async () => {
    const [first, waiting] = [await reader(), await reader()];
    const { barcode, instanceId } = await book();
    await lend(first.code, barcode);
    await admin.query('INSERT INTO circulation.hold (tenant_id, instance_id, person_id, pickup_library) VALUES ($1, $2, $3, $4)', [a.id, instanceId, waiting.id, main]);
    const back = await kiosk('checkin', { barcode, key: randomUUID() }, 'tram-2');
    expect(back.body.hold).toMatchObject({ libraryId: main, here: false });
  });

  it('Nhật ký ghi là máy, kèm client id', async () => {
    const me = await reader();
    const reply = await lend(me.code, (await book()).barcode);
    const { rows } = await admin.query(`SELECT actor_kind, detail FROM platform.audit_log WHERE resource = $1`, [`loan:${reply.body.loanId}`]);
    expect(rows).toEqual([{ actor_kind: 'client', detail: { client: 'machine:tram-1' } }]);
  });
});
