import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { SUGGESTED_RULES } from '../src/modules/circulation/rules.js';
import { IllNotices } from '../src/modules/ill/notices.js';
import { Notifier } from '../src/modules/notification/public/notify.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Liên thư viện (docs/dac-ta/ill-nhan-authority.md, mục 3.1 và 8), với PostgreSQL thật.
interface Person { id: string; code: string; token: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let main: string;
let branch: string;
let librarian: Person;
let second: Person;
let branchOnly: Person;
let desk: Person;
let partner: string;

async function person(school: School, roles: [string, string?][] = [], kind = 'undergraduate'): Promise<Person> {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người Thử Tên') RETURNING id`, [school.id, sub]);
  await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, '[2020-01-01,)')`, [school.id, rows[0].id, kind]);
  for (const [role, library] of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, library ?? null]);
  return { id: rows[0].id, code: sub, token: await idp.accessToken(sub, `${roles.length ? 'admin' : 'web'}-${school.slug}`) };
}
async function call(who: Person | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, school = a) {
  const reply = await app.inject({ method, url, headers: { host: school.host, ...(who && { authorization: `Bearer ${who.token}` }) }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const key = () => randomUUID();
const ask = (who: Person, body: object = {}) => call(who, 'POST', '/v1/me/ill/requests', { kind: 'loan', title: 'Nhan đề bí mật', requestKey: key(), ...body });
const act = (who: Person, id: string, action: string, body: object = {}) => call(who, 'POST', `/v1/ill/requests/${id}/${action}`, body);
async function asked(who: Person, body: object = {}): Promise<string> {
  const reply = await ask(who, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.id;
}
async function lending(body: object = {}): Promise<string> {
  const reply = await call(librarian, 'POST', '/v1/ill/requests', { role: 'lender', kind: 'loan', partnerId: partner, libraryId: main, title: 'Sách họ cần', requestKey: key(), ...body });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.id;
}
async function copyOf(library = main, extra = ''): Promise<string> {
  const barcode = `ILL-${randomUUID().slice(0, 8)}`;
  await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode${extra && ', loan_type'}) VALUES ($1, $2, $3, $4${extra && `, '${extra}'`})`, [a.id, a.instanceId, library, barcode]);
  return barcode;
}
const checkout = (who: Person, barcode: string) => call(desk, 'POST', '/v1/circulation/checkouts', { personId: who.id, barcode });
const outbox = async (id: string) => (await admin.query('SELECT type, data FROM platform.outbox WHERE subject = $1 ORDER BY id', [`ill-requests/${id}`])).rows;
const row = async (id: string) => (await admin.query('SELECT * FROM ill.request WHERE id = $1', [id])).rows[0];
const OK = (reply: { status: number; body: unknown }) => expect(reply.status, JSON.stringify(reply.body)).toBe(200);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'ila'), await createSchool(admin, 'ilb')];
  idp = await TestIdp.start({});
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'ill', true), ($1, 'notification', true)`, [school.id]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  branch = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  [librarian, second] = [await person(a, [['ill_librarian']]), await person(a, [['ill_librarian']])];
  branchOnly = await person(a, [['ill_librarian', branch]]);
  desk = await person(a, [['circulation_manager']]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  OK(await call(desk, 'PUT', '/v1/circulation/rules', { rules: SUGGESTED_RULES.map((rule) => ({ ...rule, libraryId: null })) }));
  partner = (await call(librarian, 'POST', '/v1/ill/partners', { name: 'Thư viện Đối Tác', email: 'ill@doitac.example', address: '1 Đường Sách' })).body.id;
  expect(partner).toBeTruthy();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([admin?.end(), idp?.stop()]);
});

describe('Bạn đọc', () => {
  it('Gửi, xem, huỷ; chỉ thấy của mình; người khác không huỷ được', async () => {
    const [mine, other] = [await person(a), await person(a)];
    const id = await asked(mine, { author: 'Tác giả', note: 'Cần chương 2' });
    expect((await call(mine, 'GET', '/v1/me/ill/requests')).body).toMatchObject({ enabled: true, limit: 5, requests: [{ id, state: 'requested', cancellable: true, note: 'Cần chương 2' }] });
    expect((await call(other, 'GET', '/v1/me/ill/requests')).body.requests).toEqual([]);
    expect((await call(other, 'POST', `/v1/me/ill/requests/${id}/cancel`)).status).toBe(404);
    // Thủ thư liên thư viện cũng là bạn đọc: phần "của tôi" không lẫn yêu cầu của người khác.
    expect((await call(librarian, 'GET', '/v1/me/ill/requests')).body.requests).toEqual([]);
    expect((await call(librarian, 'POST', `/v1/me/ill/requests/${id}/cancel`)).status).toBe(404);
    OK(await call(mine, 'POST', `/v1/me/ill/requests/${id}/cancel`));
    expect((await call(mine, 'POST', `/v1/me/ill/requests/${id}/cancel`)).body.code).toBe('bad_transition');
  });

  it('CSDL không cho bạn đọc thấy yêu cầu của người khác, kể cả khi câu truy vấn quên điều kiện', async () => {
    const [mine, other] = [await person(a), await person(a)];
    const id = await asked(mine);
    const pool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
    const seenBy = async (who: string) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.person_id', $2, true)`, [a.id, who]);
        const { rows } = await client.query(`SELECT (SELECT count(*)::int FROM ill.request WHERE id = $1) AS requests, (SELECT count(*)::int FROM ill.event WHERE request_id = $1) AS events`, [id]);
        return [rows[0].requests, rows[0].events];
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    try {
      expect(await seenBy(mine.id)).toEqual([1, 1]);
      expect(await seenBy(librarian.id)).toEqual([1, 1]);
      for (const stranger of [other.id, desk.id, '']) expect(await seenBy(stranger)).toEqual([0, 0]);
    } finally {
      await pool.end();
    }
  });

  it('Cùng khoá chỉ tạo một yêu cầu, kể cả gửi hai lần cùng lúc; khoá của người khác hay nội dung khác thì từ chối', async () => {
    const [mine, other] = [await person(a), await person(a)];
    const requestKey = key();
    const both = await Promise.all([ask(mine, { requestKey }), ask(mine, { requestKey })]);
    expect(both.map(({ status }) => status)).toEqual([201, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);
    expect((await admin.query('SELECT count(*)::int AS n FROM ill.request WHERE request_key = $1', [requestKey])).rows[0].n).toBe(1);
    expect(await outbox(both[0]!.body.id)).toHaveLength(1);
    expect((await ask(mine, { requestKey, title: 'Khác' })).body.code).toBe('key_reused');
    expect((await ask(other, { requestKey })).body.code).toBe('key_reused');
  });

  it('Tối đa 5 yêu cầu đang mở, kể cả gửi cùng lúc; gửi lại yêu cầu thứ năm không bị coi là thứ sáu', async () => {
    const mine = await person(a);
    const requestKey = key();
    const sent = await Promise.all(Array.from({ length: 6 }, () => ask(mine)));
    expect(sent.map(({ status }) => status).sort()).toEqual([201, 201, 201, 201, 201, 409]);
    expect(sent.find(({ status }) => status === 409)?.body.code).toBe('open_limit');
    OK(await call(mine, 'POST', `/v1/me/ill/requests/${sent.find(({ status }) => status === 201)!.body.id}/cancel`));
    const { id } = (await ask(mine, { requestKey })).body;
    expect((await ask(mine, { requestKey })).body.id).toBe(id);
    expect((await ask(mine)).status).toBe(409);
  });

  it('Không nhận mã người, vai hay cơ sở từ thân yêu cầu; dữ liệu sai báo đúng ô', async () => {
    const [mine, other] = [await person(a), await person(a)];
    const id = await asked(mine, { personId: other.id, personCode: other.code, role: 'lender', libraryId: main, partnerId: partner, state: 'approved' });
    expect(await row(id)).toMatchObject({ person_id: mine.id, role: 'borrower', library_id: null, partner_id: null, state: 'requested' });
    const bad = await ask(mine, { kind: 'x', title: ' ', neededBy: '2020-01-01', requestKey: 'a b' });
    expect([bad.status, Object.keys(bad.body.fields).sort()]).toEqual([422, ['kind', 'neededBy', 'requestKey', 'title']]);
    expect((await ask(mine, { neededBy: '2027-02-31' })).status).toBe(422);
  });

  it('Khách và tài khoản bị khoá không gửi được; cờ tắt thì ẩn', async () => {
    expect((await call(null, 'GET', '/v1/me/ill/requests')).status).toBe(401);
    const locked = await person(a);
    await admin.query(`UPDATE iam.person SET status = 'suspended' WHERE id = $1`, [locked.id]);
    expect((await ask(locked)).status).toBe(403);
    const mine = await person(a);
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'ill'`, [a.id]);
    try {
      expect((await call(mine, 'GET', '/v1/me/ill/requests')).body).toEqual({ enabled: false, limit: 5, requests: [] });
      expect((await ask(mine)).status).toBe(404);
      expect((await call(librarian, 'POST', '/v1/ill/requests', { role: 'lender', kind: 'copy', partnerId: partner, libraryId: main, title: 'x', requestKey: key() })).body.code).toBe('feature_off');
      expect((await call(librarian, 'GET', '/v1/ill/requests')).body.enabled).toBe(false);
    } finally {
      await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'ill'`, [a.id]);
    }
  });
});

describe('Trường mượn cho bạn đọc', () => {
  it('Trọn vòng: duyệt, gửi, nhận, trả; có nhật ký, sự kiện và thư, không có nhan đề', async () => {
    const mine = await person(a);
    const id = await asked(mine);
    expect((await act(librarian, id, 'approve')).body.fields).toHaveProperty('partnerId');
    expect((await act(librarian, id, 'approve', { partnerId: partner })).body.fields).toHaveProperty('libraryId');
    OK(await act(librarian, id, 'approve', { partnerId: partner, libraryId: main }));
    expect((await call(mine, 'POST', `/v1/me/ill/requests/${id}/cancel`)).body.code).toBe('bad_transition');
    OK(await act(librarian, id, 'ship'));
    OK(await act(librarian, id, 'receive', { dueAt: '2099-01-31' }));
    expect((await row(id)).due_at.toISOString()).toBe('2099-01-31T16:59:59.000Z');
    const letters = async () => (await admin.query('SELECT person_id AS who, template, data FROM notification.message WHERE ref = $1', [`ill-requests/${id}`])).rows;
    const [letter] = await letters();
    expect(letter).toMatchObject({ who: mine.id, template: 'ill_received' });
    OK(await act(librarian, id, 'return'));
    expect(await letters()).toEqual([]);
    const detail = (await call(librarian, 'GET', `/v1/ill/requests/${id}`)).body;
    expect(detail).toMatchObject({ state: 'returned', closed: true, personCode: mine.code });
    expect(detail.events.map((event: { state: string; actorKind: string }) => [event.state, event.actorKind])).toEqual([
      ['requested', 'reader'], ['approved', 'staff'], ['shipped', 'staff'], ['received', 'staff'], ['returned', 'staff']]);
    const events = await outbox(id);
    expect(events).toEqual([
      { type: 'vn.edu.unilib.ill.requested.v1', data: { requestId: id, personId: mine.id } }, { type: 'vn.edu.unilib.ill.received.v1', data: { requestId: id, personId: mine.id } }]);
    const { rows: audits } = await admin.query('SELECT action, detail FROM platform.audit_log WHERE resource = $1 ORDER BY at, id', [`ill-requests/${id}`]);
    expect(audits.map(({ action }) => action)).toEqual(['approve', 'ship', 'receive', 'return'].map((action) => `ill.request.${action}`));
    expect(JSON.stringify([letter, events, audits])).not.toMatch(/Nhan đề/);
  });

  it('Sai thứ tự thì 409 và không đổi gì; bản sao nhận xong là đóng', async () => {
    const mine = await person(a);
    const id = await asked(mine, { kind: 'copy' });
    for (const action of ['ship', 'receive', 'return']) expect((await act(librarian, id, action)).body.code, action).toBe('bad_transition');
    OK(await act(librarian, id, 'approve', { partnerId: partner, libraryId: main }));
    expect((await act(librarian, id, 'approve', { partnerId: partner, libraryId: main })).body.code).toBe('bad_transition');
    OK(await act(librarian, id, 'ship'));
    expect((await act(librarian, id, 'cancel', { reason: 'muộn' })).body.code).toBe('bad_transition');
    OK(await act(librarian, id, 'receive'));
    expect((await row(id)).closed_at).not.toBeNull();
    for (const action of ['return', 'receive']) expect((await act(librarian, id, action)).body.code).toBe('bad_transition');
    expect((await admin.query('SELECT count(*)::int AS n FROM ill.event WHERE request_id = $1', [id])).rows[0].n).toBe(4);
  });

  it('Hai thủ thư bấm cùng lúc: một người được, người kia 409', async () => {
    const id = await asked(await person(a));
    const both = await Promise.all([act(librarian, id, 'approve', { partnerId: partner, libraryId: main }), act(second, id, 'cancel', { reason: 'Không mượn được' })]);
    const codes = both.map(({ status }) => status).sort();
    // Duyệt trước rồi huỷ vẫn đúng thứ tự; huỷ trước thì duyệt bị từ chối.
    expect([[200, 200], [200, 409]]).toContainEqual(codes);
    const other = await asked(await person(a));
    const same = await Promise.all([librarian, second, librarian].map((who) => act(who, other, 'approve', { partnerId: partner, libraryId: main })));
    expect(same.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM ill.event WHERE request_id = $1 AND state = 'approved'`, [other])).rows[0].n).toBe(1);
  });

  it('Huỷ phải có lý do, bạn đọc thấy lý do; phí chỉ ghi trong yêu cầu', async () => {
    const mine = await person(a);
    const id = await asked(mine);
    expect((await act(librarian, id, 'cancel')).body.fields).toHaveProperty('reason');
    for (const amount of [-1, 1.5, '5000', 100_000_001]) expect((await call(librarian, 'PUT', `/v1/ill/requests/${id}/fee`, { amount })).status).toBe(422);
    OK(await call(librarian, 'PUT', `/v1/ill/requests/${id}/fee`, { amount: 25000, note: 'Cước gửi' }));
    expect((await call(librarian, 'GET', `/v1/ill/requests/${id}`)).body).toMatchObject({ feeAmount: 25000, feeNote: 'Cước gửi' });
    expect((await admin.query('SELECT count(*)::int AS n FROM circulation.ledger WHERE person_id = $1', [mine.id])).rows[0].n).toBe(0);
    OK(await act(librarian, id, 'cancel', { reason: 'Không nơi nào có' }));
    expect((await call(mine, 'GET', '/v1/me/ill/requests')).body.requests[0]).toMatchObject({ state: 'cancelled', reason: 'Không nơi nào có', closed: true });
  });

  it('Thủ thư nhập hộ theo mã bạn đọc', async () => {
    const mine = await person(a);
    const body = { role: 'borrower', kind: 'loan', title: 'Nhập hộ', libraryId: main, requestKey: key() };
    expect((await call(librarian, 'POST', '/v1/ill/requests', { ...body, personCode: 'khong-co' })).body.fields).toHaveProperty('personCode');
    const [first, again] = await Promise.all([1, 2].map(() => call(librarian, 'POST', '/v1/ill/requests', { ...body, personCode: mine.code })));
    expect([first!.status, again!.body.id]).toEqual([201, first!.body.id]);
    expect((await call(mine, 'GET', '/v1/me/ill/requests')).body.requests).toMatchObject([{ id: first!.body.id }]);
  });
});

describe('Trường cho mượn, và quầy mượn trả', () => {
  it('Cuốn đã duyệt, đã gửi hay đối tác đang giữ thì quầy không cho mượn được, và quầy nói đúng lý do; trả rồi thì được', async () => {
    const [reader, barcode, id] = [await person(a), await copyOf(), await lending()];
    OK(await act(librarian, id, 'approve', { barcode }));
    const refused = async (when: string) => {
      const reply = await checkout(reader, barcode);
      expect([reply.status, reply.body.code, reply.body.message], when).toEqual([409, 'not_loanable', expect.stringContaining('thư viện khác mượn')]);
    };
    await refused('approved');
    OK(await act(librarian, id, 'ship', { dueAt: '2099-01-31' }));
    await refused('shipped');
    OK(await act(librarian, id, 'receive'));
    await refused('received');
    OK(await act(librarian, id, 'return'));
    expect((await checkout(reader, barcode)).status).toBeLessThan(300);
    expect(await outbox(id)).toEqual([]);
  });

  it('Cuốn đang được mượn, đang giữ hay đang chuyển thì không cho đối tác mượn được', async () => {
    const [reader, lent, held, moving, id] = [await person(a), await copyOf(), await copyOf(), await copyOf(), await lending()];
    expect((await checkout(reader, lent)).status).toBeLessThan(300);
    await admin.query(`INSERT INTO circulation.hold (tenant_id, instance_id, person_id, pickup_library, item_id, state, pickup_until)
      SELECT $1, instance_id, $2, library_id, id, 'ready', now() + interval '1 day' FROM catalog.item WHERE barcode = $3`, [a.id, (await person(a)).id, held]);
    await admin.query(`INSERT INTO circulation.transfer (tenant_id, item_id, from_library, to_library) SELECT $1, id, library_id, $2 FROM catalog.item WHERE barcode = $3`, [a.id, branch, moving]);
    for (const [barcode, code] of [[lent, 'on_loan'], [held, 'held'], [moving, 'in_transit']]) {
      const reply = await act(librarian, id, 'approve', { barcode });
      expect([reply.status, reply.body.code]).toEqual([409, code]);
    }
    expect((await row(id)).state).toBe('requested');
  });

  it('Quầy và liên thư viện cùng lấy một cuốn: chỉ một bên được', async () => {
    for (let i = 0; i < 5; i++) {
      const [reader, barcode, id] = [await person(a), await copyOf(), await lending()];
      const [loan, ill] = await Promise.all([checkout(reader, barcode), act(librarian, id, 'approve', { barcode })]);
      expect([loan.status < 300, ill.status === 200].filter(Boolean), JSON.stringify([loan.body, ill.body])).toHaveLength(1);
      expect([loan.status, ill.status]).toContain(409);
    }
  });

  it('Một cuốn không hứa cho hai nơi; gửi phải có cuốn; đổi được cuốn lúc gửi; cuốn không cho mượn về thì từ chối', async () => {
    const [one, two] = [await copyOf(), await copyOf()];
    const [first, other] = [await lending(), await lending()];
    OK(await act(librarian, first, 'approve', { barcode: one }));
    expect((await act(librarian, other, 'approve', { barcode: one })).body.code).toBe('lent_out');
    OK(await act(librarian, other, 'approve'));
    expect((await act(librarian, other, 'ship')).body.fields).toHaveProperty('barcode');
    expect((await act(librarian, other, 'ship', { barcode: 'khong-co' })).status).toBe(422);
    expect((await act(librarian, other, 'ship', { barcode: await copyOf(main, 'reference') })).status).toBe(422);
    OK(await act(librarian, first, 'ship', { barcode: two }));
    OK(await act(librarian, other, 'ship', { barcode: one }));
  });

  it('Phiếu và thư mẫu không có tên hay mã bạn đọc', async () => {
    const mine = await person(a);
    const id = await asked(mine, { neededBy: '2099-02-01' });
    OK(await act(librarian, id, 'approve', { partnerId: partner, libraryId: main }));
    const slip = (await call(librarian, 'GET', `/v1/ill/requests/${id}/slip`)).body;
    expect(slip.letter).toMatchObject({ to: 'ill@doitac.example', subject: expect.stringContaining(slip.code) });
    expect(slip.letter.body).toMatch(/Kính gửi Thư viện Đối Tác,[\s\S]*Nhan đề bí mật[\s\S]*01\/02\/2099/);
    expect(JSON.stringify(slip)).not.toMatch(new RegExp(`Người Thử|${mine.code}|${mine.id}`));
  });
});

describe('Quyền', () => {
  it('Chỉ thủ thư liên thư viện; bạn đọc, quầy, quản trị trường và trường khác đều không', async () => {
    const id = await asked(await person(a));
    for (const other of [await person(a), desk, await person(a, [['tenant_admin']])]) {
      expect((await call(other, 'GET', '/v1/ill/requests')).status).toBe(403);
      expect((await act(other, id, 'cancel', { reason: 'x' })).status).toBe(403);
    }
    const foreign = await person(b, [['ill_librarian']]);
    expect((await call(foreign, 'GET', `/v1/ill/requests/${id}`, undefined, b)).status).toBe(404);
    expect((await call(foreign, 'GET', '/v1/ill/requests', undefined, b)).body).toMatchObject({ total: 0, requests: [] });
    expect((await call(foreign, 'GET', '/v1/ill/partners', undefined, b)).body.partners).toEqual([]);
  });

  it('Thủ thư của một cơ sở: thấy yêu cầu chưa ai nhận và của cơ sở mình, không thấy hay đụng được của cơ sở khác', async () => {
    const mine = await person(a);
    const [fresh, elsewhere] = [await asked(mine), await asked(mine)];
    OK(await act(librarian, elsewhere, 'approve', { partnerId: partner, libraryId: main }));
    const lent = await lending();
    const seen = async (id: string) => (await call(branchOnly, 'GET', `/v1/ill/requests/${id}`)).status;
    expect([await seen(fresh), await seen(elsewhere), await seen(lent)]).toEqual([200, 404, 404]);
    const listed = (await call(branchOnly, 'GET', '/v1/ill/requests')).body.requests as { libraryId: string | null }[];
    expect(listed.every(({ libraryId }) => libraryId === null || libraryId === branch)).toBe(true);
    for (const id of [elsewhere, lent]) expect((await act(branchOnly, id, 'cancel', { reason: 'x' })).status).toBe(404);
    expect((await act(branchOnly, fresh, 'approve', { partnerId: partner, libraryId: main })).body.code).toBe('wrong_library');
    OK(await act(branchOnly, fresh, 'approve', { partnerId: partner }));
    expect((await row(fresh)).library_id).toBe(branch);
  });

  it('Đối tác: tên không trùng, ngừng trao đổi thì không chọn được nữa', async () => {
    const make = (name: string, extra: object = {}) => call(librarian, 'POST', '/v1/ill/partners', { name, ...extra });
    expect((await make('')).status).toBe(422);
    expect((await make('X', { email: 'khong phai' })).body.fields).toHaveProperty('email');
    const { id } = (await make('Thư viện Hai')).body;
    expect((await make('Thư viện Hai')).body.code).toBe('partner_taken');
    expect((await call(librarian, 'PUT', `/v1/ill/partners/${id}`, { name: 'Thư viện Đối Tác' })).body.code).toBe('partner_taken');
    OK(await call(librarian, 'PUT', `/v1/ill/partners/${id}`, { name: 'Thư viện Hai', active: false }));
    expect((await act(librarian, await asked(await person(a)), 'approve', { partnerId: id, libraryId: main })).body.fields).toHaveProperty('partnerId');
  });

  it('Danh sách lọc theo vai, trạng thái, đối tác và phân trang', async () => {
    const all = (await call(librarian, 'GET', '/v1/ill/requests?role=lender')).body;
    expect(all.requests.every((request: { role: string }) => request.role === 'lender')).toBe(true);
    expect(all.libraries).toHaveLength(2);
    const some = (await call(librarian, 'GET', `/v1/ill/requests?role=borrower&state=requested&libraryId=&partnerId=`)).body;
    expect(some.requests.every((request: { state: string }) => request.state === 'requested')).toBe(true);
    const [one, two] = [(await call(librarian, 'GET', '/v1/ill/requests?page=1')).body, (await call(librarian, 'GET', '/v1/ill/requests?page=2')).body];
    expect(one.requests).toHaveLength(20);
    expect(one.total).toBeGreaterThan(20);
    expect(two.requests.some(({ id }: { id: string }) => one.requests.some((request: { id: string }) => request.id === id))).toBe(false);
    expect((await call(librarian, 'GET', '/v1/ill/requests?partnerId=x')).status).toBe(422);
  });
});

describe('Việc nền', () => {
  async function asWorker(school: School, job: 'dueSoon' | 'overdue' | 'anonymize', times = 1) {
    const pool = new pg.Pool({ connectionString: inject('workerUrl'), max: 2 });
    try {
      const tenants = app.get(TenantContext);
      const worker = new IllNotices(new Database(pool, tenants), app.get(Notifier, { strict: false }));
      return await Promise.all(Array.from({ length: times }, () => tenants.run(school, () => worker[job]())));
    } finally {
      await pool.end();
    }
  }
  async function holding(dueIn: string): Promise<{ id: string; who: Person }> {
    const who = await person(a);
    const id = await asked(who);
    OK(await act(librarian, id, 'approve', { partnerId: partner, libraryId: main }));
    OK(await act(librarian, id, 'ship'));
    OK(await act(librarian, id, 'receive'));
    await admin.query(`UPDATE ill.request SET due_at = now() + $2::interval WHERE id = $1`, [id, dueIn]);
    return { id, who };
  }
  const types = async (id: string) => (await outbox(id)).map(({ type }) => type.split('.')[4]);

  it('Nhắc trước hạn 2 ngày và báo quá hạn, mỗi hạn một lần dù hai worker; đổi hạn thì nhắc lại', async () => {
    const [soon, late, far] = [await holding('1 day'), await holding('-1 day'), await holding('5 days')];
    await asWorker(b, 'overdue');
    expect(await types(late.id)).toEqual(['requested', 'received']);
    await asWorker(a, 'dueSoon', 2);
    await asWorker(a, 'dueSoon');
    await asWorker(a, 'overdue', 2);
    await asWorker(a, 'overdue');
    expect(await types(soon.id)).toEqual(['requested', 'received', 'due_soon']);
    expect(await types(late.id)).toEqual(['requested', 'received', 'overdue']);
    expect(await types(far.id)).toEqual(['requested', 'received']);
    expect((await outbox(late.id)).at(-1).data).toEqual({ requestId: late.id, personId: late.who.id });
    const { rows } = await admin.query('SELECT template FROM notification.message WHERE ref = $1', [`ill-requests/${late.id}`]);
    expect(rows).toEqual([{ template: 'ill_overdue' }]);
    await admin.query(`UPDATE ill.request SET due_at = due_at + interval '1 hour' WHERE id = $1`, [soon.id]);
    await asWorker(a, 'dueSoon');
    expect(await types(soon.id)).toEqual(['requested', 'received', 'due_soon', 'due_soon']);
  });

  it('Ẩn danh 180 ngày sau khi đóng; chưa đủ ngày hay còn mở thì giữ; nhật ký không giữ mã bạn đọc', async () => {
    const who = await person(a);
    const [old, recent, open] = [await asked(who, { note: 'Của tôi' }), await asked(who), await asked(who)];
    for (const id of [old, recent]) OK(await act(librarian, id, 'cancel', { reason: 'Không có' }));
    await admin.query(`UPDATE ill.request SET closed_at = now() - interval '181 days' WHERE id = $1`, [old]);
    await admin.query(`UPDATE ill.request SET closed_at = now() - interval '179 days' WHERE id = $1`, [recent]);
    await asWorker(b, 'anonymize');
    expect((await row(old)).person_id).toBe(who.id);
    await asWorker(a, 'anonymize');
    expect(await row(old)).toMatchObject({ person_id: null, note: null, reason: null, title: 'Nhan đề bí mật' });
    for (const id of [recent, open]) expect((await row(id)).person_id).toBe(who.id);
    const { rows } = await admin.query('SELECT actor_id FROM ill.event WHERE request_id = $1', [old]);
    expect(rows.map(({ actor_id }) => actor_id)).toEqual([null, librarian.id]);
    expect((await call(librarian, 'GET', `/v1/ill/requests/${old}`)).body).toMatchObject({ anonymized: true, personName: null });
  });
});
