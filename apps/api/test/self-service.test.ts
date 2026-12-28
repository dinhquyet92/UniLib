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

describe('Lệnh SIP2 tuỳ chọn: chặn thẻ (01) và thu phí (37)', () => {
  const stationId = async (clientId: string) => (await call('/v1/self-service/stations', manager)).body.stations.find((s: { clientId: string }) => s.clientId === clientId).id as string;
  const enable = async (clientId: string, sipCommands: string[]) => call(`/v1/self-service/stations/${await stationId(clientId)}`, manager, { sipCommands }, { method: 'PUT' });

  it('Tắt mặc định theo trạm; bật là do quản lý, và chỉ nhận lệnh có hỗ trợ', async () => {
    const person = await reader();
    expect((await kiosk('session')).body.commands).toEqual([]);
    for (const [path, body] of [['patrons/block', { patron: person.code }], ['fees/paid', { patron: person.code, amount: 1000, currency: 'VND', reference: 'x' }]] as const) {
      const reply = await kiosk(path, body);
      expect(reply.status).toBe(403);
      expect(reply.body.code).toBe('command_off');
    }
    expect((await enable('tram-1', ['15'])).status).toBe(422); // 15 chờ tài liệu của hãng máy
    expect((await enable('tram-1', ['37', '01', '01'])).status).toBe(200);
    expect((await kiosk('session')).body.commands).toEqual(['01', '37']);
    expect((await call('/v1/self-service/stations', manager)).body.stations.find((s: { clientId: string }) => s.clientId === 'tram-1').sipCommands).toEqual(['01', '37']);
    expect((await kiosk('session', undefined, 'tram-2')).body.commands).toEqual([]); // trạm khác không đổi
    await enable('tram-1', []);
    expect((await kiosk('session')).body.commands).toEqual([]);
  });

  it('01 chặn mượn, gia hạn, đặt trước; báo lần hai là lặp lại; chỉ thủ thư gỡ, bắt buộc lý do', async () => {
    await enable('tram-1', ['01']);
    const person = await reader();
    const first = await book();
    expect((await lend(person.code, first.barcode)).status).toBe(200);
    const blocked = await kiosk('patrons/block', { patron: person.code, retained: true });
    expect(blocked.body).toEqual({ already: false });
    expect((await kiosk('patrons/block', { patron: person.code })).body).toEqual({ already: true });
    expect((await kiosk('patrons/lookup', { code: person.code })).body.blocks).toEqual([{ code: 'card_blocked', message: expect.any(String) }]);

    const refused = await lend(person.code, (await book()).barcode);
    expect([refused.status, refused.body.code]).toEqual([409, 'card_blocked']);
    const renew = await kiosk('renew', { patron: person.code, barcode: first.barcode, key: randomUUID() });
    expect([renew.status, renew.body.code]).toEqual([409, 'card_blocked']);

    const rows = (await admin.query(`SELECT action, ip FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'circulation.card.%'`, [a.id])).rows;
    expect(rows.filter((row) => row.action === 'circulation.card.block')).toHaveLength(1);

    expect((await call(`/v1/circulation/patrons/${person.id}/card-block/release`, desk, {})).status).toBe(422);
    expect((await call(`/v1/circulation/patrons/${person.id}/card-block/release`, desk, { reason: 'Bạn đọc đã xuất trình thẻ' })).body).toEqual({ released: true });
    expect((await call(`/v1/circulation/patrons/${person.id}/card-block/release`, desk, { reason: 'Lần hai' })).status).toBe(409);
    expect((await lend(person.code, (await book()).barcode)).status).toBe(200);
    expect((await kiosk('patrons/block', { patron: person.code })).body).toEqual({ already: false }); // chặn lại được sau khi đã gỡ
    await enable('tram-1', []);
  });

  it('37 chỉ nhận VND, số nguyên dương, có mã giao dịch; không quá số nợ; gửi lại không ghi hai lần', async () => {
    await enable('tram-1', ['37']);
    const person = await reader();
    await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 9000)`, [a.id, person.id]);
    const pay = (extra: object) => kiosk('fees/paid', { patron: person.code, amount: 4000, currency: 'VND', reference: 'TXN-1', ...extra });
    expect((await pay({ currency: 'USD' })).status).toBe(422);
    expect((await pay({ amount: 10.5 })).status).toBe(422);
    expect((await pay({ amount: -5 })).status).toBe(422);
    expect((await pay({ reference: undefined })).status).toBe(422);
    const over = await pay({ amount: 9001, reference: 'TXN-2' });
    expect([over.status, over.body.code]).toEqual([422, 'over_balance']);
    expect((await pay({})).body).toEqual({ accepted: true, already: false, balance: 5000 });
    expect((await pay({})).body).toEqual({ accepted: true, already: true, balance: 5000 });
    const long = 'T'.repeat(150);
    expect((await pay({ amount: 1000, reference: long })).body.balance).toBe(4000);
    const { rows } = await admin.query(`SELECT external_ref FROM circulation.ledger WHERE person_id = $1 AND kind = 'payment' ORDER BY created_at`, [person.id]);
    expect(rows.map((row) => row.external_ref[0] + row.external_ref.length)).toEqual(['s9', 's64']);
    await enable('tram-1', []);
  });
});

describe('Dấu vân tay thay khoá idempotency', () => {
  const FP = (n: string) => n.padEnd(64, '0');

  it('cùng dấu vân tay cùng khoá: gửi lại (kể cả sau khi cầu nối khởi động lại) không mượn hai lần; thao tác khác thì đổi khoá', async () => {
    const person = await reader();
    const item = await book();
    const body = { patron: person.code, barcode: item.barcode, fingerprint: FP('a') };
    const first = await kiosk('checkout', body);
    expect(first.status).toBe(200);
    expect(first.body.already).toBe(false);
    expect((await kiosk('checkout', body)).body).toEqual(first.body); // cùng khoá: nhận lại đúng kết quả cũ
    const keyOf = async () => (await admin.query(`SELECT key, fingerprint FROM circulation.kiosk_operation WHERE tenant_id = $1 AND barcode = $2`, [a.id, item.barcode])).rows[0];
    const k1 = await keyOf();
    await kiosk('checkout', body);
    expect(await keyOf()).toEqual(k1);
    // Thao tác khác trên cuốn đó (trả sách): khoá đổi.
    expect((await kiosk('checkin', { barcode: item.barcode, fingerprint: FP('b') })).status).toBe(200);
    const k2 = await keyOf();
    expect(k2.key).not.toBe(k1.key);
    // Mượn lại bằng đúng tin cũ (đồng hồ thiết bị đứng yên): không nhận lại kết quả cũ.
    const again = await kiosk('checkout', body);
    expect(again.status).toBe(200);
    expect(again.body.already).toBe(false);
    expect((await keyOf()).key).not.toBe(k2.key);
  });

  it('quá 10 phút thì dùng khoá mới; dấu vân tay sai dạng bị từ chối; vẫn nhận `key` của cầu nối cũ', async () => {
    const person = await reader();
    const item = await book();
    const body = { patron: person.code, barcode: item.barcode, fingerprint: FP('c') };
    expect((await kiosk('checkout', body)).status).toBe(200);
    const before = (await admin.query(`SELECT key FROM circulation.kiosk_operation WHERE tenant_id = $1 AND barcode = $2`, [a.id, item.barcode])).rows[0].key;
    await admin.query(`UPDATE circulation.kiosk_operation SET at = now() - interval '11 minutes' WHERE tenant_id = $1 AND barcode = $2`, [a.id, item.barcode]);
    await kiosk('checkout', body);
    expect((await admin.query(`SELECT key FROM circulation.kiosk_operation WHERE tenant_id = $1 AND barcode = $2`, [a.id, item.barcode])).rows[0].key).not.toBe(before);
    expect((await kiosk('checkout', { ...body, fingerprint: 'khong-hop-le' })).status).toBe(422);
    expect((await kiosk('checkout', { patron: person.code, barcode: item.barcode, key: randomUUID() })).status).toBe(200);
    expect((await kiosk('checkout', { patron: person.code, barcode: item.barcode })).status).toBe(422); // thiếu cả hai
  });
});
