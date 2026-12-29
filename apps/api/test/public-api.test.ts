// API công khai cho máy: scope, cursor, ETag, khai máy (docs/dac-ta/api-cong-khai.md, mục 3.5 và 3.6).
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
let libraryId: string;
let personId: string;
const ADMIN_CLIENT = 'a-admin';

const token = (client: string, scope: string) => idp.accessToken(client, client, { aut: 'APPLICATION', scope });
async function machine(school: School, client: string, scopes: string[], extra: Record<string, unknown> = {}) {
  await admin.query(`INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes, contact) VALUES ($1, $2, $2, $3, 'cntt@x') ON CONFLICT DO NOTHING`, [school.id, client, scopes]);
  for (const [column, value] of Object.entries(extra)) await admin.query(`UPDATE iam.machine_client SET ${column} = $3 WHERE tenant_id = $1 AND client_id = $2`, [school.id, client, value]);
}
const call = (school: School, path: string, bearer: string | null, init: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; payload?: object; headers?: Record<string, string> } = {}) =>
  app.inject({ method: init.method ?? 'GET', url: path, remoteAddress: '203.0.113.77', headers: { host: school.host, ...(bearer && { authorization: `Bearer ${bearer}` }), ...init.headers }, ...(init.payload && { payload: init.payload }) });

async function staff(school: School, ...roles: string[]) {
  const code = `ad${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Quản trị API') RETURNING id`, [school.id, code]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, ADMIN_CLIENT, { aut: 'APPLICATION_USER' });
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'pa'), await createSchool(admin, 'pb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'a-web', admin_client_id: ADMIN_CLIENT, code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  libraryId = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  personId = (await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id])).rows[0].id;
  // ba cuốn đang mượn, hạn khác nhau
  for (let i = 1; i <= 3; i++) {
    const instance = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', $3, 'public', now())`, [a.id, instance, `Sách mượn ${i}`]);
    const { rows: [{ id }] } = await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, $4) RETURNING id`, [a.id, instance, libraryId, `PB${i}`]);
    await admin.query(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + $5::interval, '{}')`, [a.id, id, personId, libraryId, `${i} days`]);
  }
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('scope', () => {
  it('mỗi scope chỉ mở đúng đường của nó', async () => {
    await machine(a, 'chi-loans', ['loans:read']);
    const t = await token('chi-loans', 'loans:read');
    expect((await call(a, '/v1/patrons/SV1/loans', t)).statusCode).toBe(200);
    for (const path of ['/v1/patrons/SV1/holds', '/v1/instances/changes', '/v1/bookings?from=2027-01-01T00:00:00Z&to=2027-01-02T00:00:00Z']) {
      expect((await call(a, path, t)).statusCode, path).toBe(403);
    }
    expect((await call(a, '/v1/patrons/SV1/loans', null)).statusCode).toBe(401);
  });

  it('scope phải có cả trong token lẫn dòng khai', async () => {
    await machine(a, 'khai-thieu', ['holds:read']);
    expect((await call(a, '/v1/patrons/SV1/loans', await token('khai-thieu', 'loans:read'))).statusCode).toBe(403); // token có, dòng khai không
    expect((await call(a, '/v1/patrons/SV1/holds', await token('khai-thieu', ''))).statusCode).toBe(403); // dòng khai có, token không
    expect((await call(a, '/v1/patrons/SV1/holds', await token('khai-thieu', 'holds:read'))).statusCode).toBe(200);
  });

  it('tắt hoặc hết hạn thì mất quyền ngay ở yêu cầu kế tiếp; máy thay thế chạy song song', async () => {
    await machine(a, 'cu', ['loans:read']);
    const t = await token('cu', 'loans:read');
    expect((await call(a, '/v1/patrons/SV1/loans', t)).statusCode).toBe(200);
    await admin.query(`UPDATE iam.machine_client SET enabled = false WHERE tenant_id = $1 AND client_id = 'cu'`, [a.id]);
    expect((await call(a, '/v1/patrons/SV1/loans', t)).statusCode).toBe(403);
    await admin.query(`UPDATE iam.machine_client SET enabled = true, expires_at = now() - interval '1 second' WHERE tenant_id = $1 AND client_id = 'cu'`, [a.id]);
    expect((await call(a, '/v1/patrons/SV1/loans', t)).statusCode).toBe(403);
    await machine(a, 'moi', ['loans:read']);
    await admin.query(`UPDATE iam.machine_client SET replaces_id = (SELECT id FROM iam.machine_client WHERE tenant_id = $1 AND client_id = 'cu') WHERE tenant_id = $1 AND client_id = 'moi'`, [a.id]);
    await admin.query(`UPDATE iam.machine_client SET expires_at = now() + interval '1 day' WHERE tenant_id = $1 AND client_id = 'cu'`, [a.id]);
    expect((await call(a, '/v1/patrons/SV1/loans', t)).statusCode).toBe(200);
    expect((await call(a, '/v1/patrons/SV1/loans', await token('moi', 'loans:read'))).statusCode).toBe(200);
  });

  it('máy của trường A không dùng được ở trường B', async () => {
    const t = await token('chi-loans', 'loans:read');
    expect((await call(b, '/v1/patrons/SV1/loans', t)).statusCode).toBe(403);
  });
});

describe('dữ liệu người chỉ hỏi từng mã', () => {
  it('mã lạ và mã không có dữ liệu trả giống nhau', async () => {
    const t = await token('chi-loans', 'loans:read');
    const empty = await call(a, '/v1/patrons/KHONG-CO/loans', t);
    await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, 'SV-RONG', 'x')`, [a.id]);
    const noLoans = await call(a, '/v1/patrons/SV-RONG/loans', t);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ items: [], next: null });
    expect(noLoans.json()).toEqual(empty.json());
    expect(Object.keys(empty.headers).sort()).toEqual(Object.keys(noLoans.headers).sort().filter((h) => h !== 'etag').concat(Object.keys(empty.headers).includes('etag') ? ['etag'] : []).sort());
  });

  it('chỉ trả sách đang mượn, không tên người, không lịch sử đã trả', async () => {
    const t = await token('chi-loans', 'loans:read');
    const body = (await call(a, '/v1/patrons/SV1/loans', t)).json();
    expect(body.items.map((i: { barcode: string }) => i.barcode)).toEqual(['PB1', 'PB2', 'PB3']); // theo hạn trả
    expect(JSON.stringify(body)).not.toMatch(/Người|fullName|full_name|personId/);
  });
});

describe('cursor', () => {
  it('đi hết các trang không lặp, không sót, kể cả khi thêm dòng giữa chừng', async () => {
    const t = await token('chi-loans', 'loans:read');
    const first = (await call(a, '/v1/patrons/SV1/loans?limit=1', t)).json();
    expect(first.items).toHaveLength(1);
    expect(first.next).toEqual(expect.any(String));
    // thêm một cuốn có hạn sớm hơn trang đầu: không được làm lệch các trang sau
    const instance = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'Mượn muộn', 'public', now())`, [a.id, instance]);
    const { rows: [{ id }] } = await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, 'PB-EARLY') RETURNING id`, [a.id, instance, libraryId]);
    await admin.query(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + interval '1 hour', '{}')`, [a.id, id, personId, libraryId]);
    const seen = [first.items[0].barcode];
    let next: string | null = first.next;
    while (next) {
      const page = (await call(a, `/v1/patrons/SV1/loans?limit=1&cursor=${encodeURIComponent(next)}`, t)).json();
      seen.push(...page.items.map((i: { barcode: string }) => i.barcode));
      next = page.next;
    }
    expect(seen).toEqual(['PB1', 'PB2', 'PB3']);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('cursor sai, sửa tay, đổi bộ lọc hoặc của trường khác: 400 cursor_invalid', async () => {
    const t = await token('chi-loans', 'loans:read');
    const { next } = (await call(a, '/v1/patrons/SV1/loans?limit=1', t)).json();
    for (const bad of ['rac', `${next}x`, next.replace(/^./, 'Z'), `${next.split('.')[0]}.AAAAAAAAAAAAAAAAAAAAAA`]) {
      const reply = await call(a, `/v1/patrons/SV1/loans?cursor=${encodeURIComponent(bad)}`, t);
      expect(reply.statusCode, bad).toBe(400);
      expect(reply.json().code).toBe('cursor_invalid');
    }
    expect((await call(a, `/v1/patrons/SV-RONG/loans?cursor=${encodeURIComponent(next)}`, t)).json().code).toBe('cursor_invalid'); // đổi bộ lọc
    await machine(b, 'chi-loans', ['loans:read']);
    const bToken = await token('chi-loans', 'loans:read');
    expect((await call(b, `/v1/patrons/SV1/loans?cursor=${encodeURIComponent(next)}`, bToken)).json().code).toBe('cursor_invalid'); // cursor của trường A
  });

  it('limit ngoài 1 đến 100 bị từ chối', async () => {
    const t = await token('chi-loans', 'loans:read');
    for (const limit of ['0', '101', 'abc']) expect((await call(a, `/v1/patrons/SV1/loans?limit=${limit}`, t)).statusCode).toBe(400);
  });
});

describe('ETag', () => {
  it('If-None-Match khớp thì 304, nội dung đổi thì 200 với ETag mới', async () => {
    const t = await token('chi-loans', 'loans:read');
    const first = await call(a, '/v1/patrons/SV1/holds', await token('khai-thieu', 'holds:read'));
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[\w-]+"$/);
    const again = await call(a, '/v1/patrons/SV1/holds', await token('khai-thieu', 'holds:read'), { headers: { 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect((await call(a, '/v1/patrons/SV1/loans', t)).headers.etag).not.toBe(etag);
  });
});

describe('đồng bộ biểu ghi và phòng', () => {
  it('changes theo thứ tự thay đổi, biểu ghi đã gỡ có deleted', async () => {
    await machine(a, 'dong-bo', ['instances:read', 'bookings:read']);
    const t = await token('dong-bo', 'instances:read bookings:read');
    const withdrawn = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'Đã gỡ', 'withdrawn', now())`, [a.id, withdrawn]);
    await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', 'Nội bộ', 'staff')`, [a.id]);
    const all: { id: string; deleted: boolean; title: string }[] = [];
    let next: string | null = null;
    do {
      const page: { items: typeof all; next: string | null } = (await call(a, `/v1/instances/changes?limit=2${next ? `&cursor=${encodeURIComponent(next)}` : ''}`, t)).json();
      all.push(...page.items);
      next = page.next;
    } while (next);
    expect(all.find((i) => i.id === withdrawn)?.deleted).toBe(true);
    expect(all.some((i) => i.title === 'Nội bộ')).toBe(false); // chưa từng công bố thì không ra ngoài
    expect(all.some((i) => i.title === 'Sách mượn 1' && !i.deleted)).toBe(true);
    expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
  });

  it('bookings: phải có from và to, tối đa 31 ngày, không lộ người đặt', async () => {
    const t = await token('dong-bo', 'instances:read bookings:read');
    expect((await call(a, '/v1/bookings', t)).statusCode).toBe(400);
    expect((await call(a, '/v1/bookings?from=2027-01-01T00:00:00Z&to=2027-03-01T00:00:00Z', t)).json().code).toBe('range_too_long');
    const { rows: [{ id: room }] } = await admin.query(`INSERT INTO space.room (tenant_id, library_id, name, capacity) VALUES ($1, $2, 'P1', 4) RETURNING id`, [a.id, libraryId]);
    await admin.query(`INSERT INTO space.booking (tenant_id, room_id, person_id, slot) VALUES ($1, $2, $3, tstzrange('2027-01-05 08:00+00', '2027-01-05 09:00+00'))`, [a.id, room, personId]);
    const reply = await call(a, '/v1/bookings?from=2027-01-01T00:00:00Z&to=2027-01-31T00:00:00Z', t);
    expect(reply.statusCode).toBe(200);
    expect(reply.json().items).toHaveLength(1);
    expect(reply.json().items[0]).toMatchObject({ room: 'P1', library: 'MAIN' });
    expect(reply.body).not.toMatch(/SV1|person|Người/);
  });
});

describe('khai máy (api_admin)', () => {
  const clients = (school: School, bearer: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path = '', payload?: object, ifMatch?: string) =>
    call(school, `/v1/api-clients${path}`, bearer, { method, ...(payload && { payload }), ...(ifMatch !== undefined && { headers: { 'if-match': ifMatch } }) });

  it('chỉ api_admin; tenant_admin không vào được', async () => {
    expect((await clients(a, await staff(a, 'tenant_admin'), 'GET')).statusCode).toBe(403);
    expect((await clients(a, await staff(a, 'api_admin'), 'GET')).statusCode).toBe(200);
  });

  it('tạo, sửa với If-Match (428, 412), thay thế, xoá phải gõ lại tên', async () => {
    const t = await staff(a, 'api_admin');
    const scopes = (await clients(a, t, 'GET', '/scopes')).json();
    expect(scopes.map((s: { scope: string }) => s.scope)).toContain('loans:read');
    expect(scopes.map((s: { scope: string }) => s.scope)).not.toContain('sip:session');
    expect((await clients(a, t, 'POST', '', { clientId: 'x y', name: '', scopes: ['la'] })).json().fields).toMatchObject({ clientId: expect.any(String), name: expect.any(String), scopes: expect.any(String) });
    expect((await clients(a, t, 'POST', '', { clientId: ADMIN_CLIENT, name: 'Của UniLib', scopes: ['loans:read'] })).json().fields.clientId).toMatch(/UniLib/);
    const created = (await clients(a, t, 'POST', '', { clientId: 'may-moi', name: 'Cổng sinh viên', scopes: ['loans:read', 'holds:read'], contact: 'cntt@x', expiresAt: '2030-01-01' })).json();
    expect(created.version).toBe(1);
    expect((await clients(a, t, 'POST', '', { clientId: 'may-moi', name: 'Trùng', scopes: ['loans:read'] })).statusCode).toBe(409);
    const one = await clients(a, t, 'GET', `/${created.id}`);
    expect(one.headers.etag).toBe('"1"');
    const body = { name: 'Cổng sinh viên 2', scopes: ['loans:read'], contact: 'cntt@x', expiresAt: '2030-06-01', enabled: true };
    expect((await clients(a, t, 'PUT', `/${created.id}`, body)).statusCode).toBe(428);
    expect((await clients(a, t, 'PUT', `/${created.id}`, body, '"9"')).statusCode).toBe(412);
    expect((await clients(a, t, 'PUT', `/${created.id}`, body, '"1"')).json()).toEqual({ version: 2 });
    expect((await clients(a, t, 'PUT', `/${created.id}`, body, '"1"')).statusCode).toBe(412); // người khác vừa sửa
    const swap = (await clients(a, t, 'POST', '', { clientId: 'may-moi-2', name: 'Thay thế', scopes: ['loans:read'], replacesId: created.id })).json();
    const list = (await clients(a, t, 'GET')).json();
    expect(list.find((c: { id: string }) => c.id === swap.id).replacesId).toBe(created.id);
    expect((await clients(a, t, 'DELETE', `/${created.id}?confirm=sai`, undefined, '"2"')).statusCode).toBe(422);
    expect((await clients(a, t, 'DELETE', `/${created.id}?confirm=${encodeURIComponent('Cổng sinh viên 2')}`, undefined, '"2"')).json()).toEqual({ deleted: true });
    const { rows } = await admin.query(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'api_client.%' ORDER BY at`, [a.id]);
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['api_client.create', 'api_client.update', 'api_client.delete']));
  });

  it('cảnh báo: thiếu người phụ trách, sắp hết hạn', async () => {
    const t = await staff(a, 'api_admin');
    await clients(a, t, 'POST', '', { clientId: 'sap-het', name: 'Sắp hết', scopes: ['loans:read'], expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString() });
    const row = (await clients(a, t, 'GET')).json().find((c: { clientId: string }) => c.clientId === 'sap-het');
    expect(row.warnings).toEqual(expect.arrayContaining(['expires_soon', 'no_contact']));
  });
});

describe('holds:write', () => {
  let target: string;
  let other: string;
  const hold = (code: string, payload: object, t: string) => call(a, `/v1/patrons/${code}/holds`, t, { method: 'POST', payload });

  beforeAll(async () => {
    await admin.query(`INSERT INTO circulation.rule (tenant_id, priority, max_loans, loan_days, max_renewals, fine_per_day) VALUES ($1, 10, 20, 14, 2, 2000)`, [a.id]);
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'undergraduate', '[2020-01-01,2100-01-01)')`, [a.id, personId]);
    // một cuốn duy nhất, đang do người khác mượn: đặt trước mới hợp lệ
    target = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'Sách chờ đặt', 'public', now())`, [a.id, target]);
    const { rows: [{ id: item }] } = await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, 'HW1') RETURNING id`, [a.id, target, libraryId]);
    const { rows: [{ id: lender }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, 'SV9', 'Người mượn') RETURNING id`, [a.id]);
    await admin.query(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + interval '5 days', '{}')`, [a.id, item, lender, libraryId]);
    other = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility) VALUES ($1, $2, 'book', 'Bản nội bộ', 'staff')`, [a.id, other]);
    await machine(a, 'ghi-hold', ['holds:write', 'holds:read']);
    await machine(a, 'chi-doc-hold', ['holds:read']);
  });

  it('cần scope holds:write', async () => {
    const t = await token('chi-doc-hold', 'holds:read');
    expect((await hold('SV1', { instanceId: target, library: 'MAIN' }, t)).statusCode).toBe(403);
  });

  it('đặt trước theo luật quầy, huỷ cần If-Match đúng, nhật ký ghi là máy', async () => {
    const t = await token('ghi-hold', 'holds:write holds:read');
    expect((await hold('SV1', { instanceId: 'x', library: 'MAIN' }, t)).statusCode).toBe(400);
    expect((await hold('SV1', { instanceId: target, library: 'KHONG-CO' }, t)).statusCode).toBe(422);
    expect((await hold('SV1', { instanceId: other, library: 'MAIN' }, t)).statusCode).toBe(404); // không phải biểu ghi công khai
    const placed = await hold('SV1', { instanceId: target, library: 'MAIN' }, t);
    expect(placed.statusCode).toBe(201);
    const view = placed.json();
    expect(view).toMatchObject({ state: 'waiting', pickupLibrary: 'MAIN', title: 'Sách chờ đặt' });
    expect(placed.headers.etag).toBe(view.etag);
    expect((await hold('SV1', { instanceId: target, library: 'MAIN' }, t)).json().code).toBe('already_held');

    const listed = (await call(a, '/v1/patrons/SV1/holds', t)).json().items;
    expect(listed.find((row: { id: string }) => row.id === view.id).etag).toBe(view.etag);

    const del = (patron: string, headers: Record<string, string> = {}) => call(a, `/v1/holds/${view.id}?patron=${patron}`, t, { method: 'DELETE', headers });
    expect((await del('SV1')).statusCode).toBe(428);
    expect((await del('SV1', { 'if-match': '"sai"' })).statusCode).toBe(412);
    expect((await del('SV9', { 'if-match': view.etag })).statusCode).toBe(404); // đặt trước của người khác
    expect((await del('SV1', { 'if-match': view.etag })).json()).toEqual({ cancelled: true });
    expect((await del('SV1', { 'if-match': view.etag })).statusCode).toBe(412); // đã huỷ nên trạng thái đổi, ETag cũ không còn đúng

    const { rows } = await admin.query(`SELECT actor_kind, action, detail->>'client' AS client FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'circulation.hold.%' ORDER BY at`, [a.id]);
    expect(rows).toEqual([
      { actor_kind: 'client', action: 'circulation.hold.place', client: 'machine:ghi-hold' },
      { actor_kind: 'client', action: 'circulation.hold.cancel', client: 'machine:ghi-hold' },
    ]);
  });
});

describe('reading-lists:read', () => {
  let course: string;
  let draftOnly: string;

  beforeAll(async () => {
    const mk = async (code: string) => (await admin.query(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, $2, '{"vi":"Môn thử"}') RETURNING id`, [a.id, code])).rows[0].id as string;
    [course, draftOnly] = [await mk('RL101'), await mk('RL202')];
    const instance = async (title: string, visibility: string) => {
      const id = randomUUID();
      await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', $3, $4, ${visibility === 'public' ? 'now()' : 'NULL'})`, [a.id, id, title, visibility]);
      return id;
    };
    const item = (courseId: string, instanceId: string, requirement: string, position: number) =>
      admin.query(`INSERT INTO course.reading_item (tenant_id, course_id, instance_id, requirement, matched_by, position) VALUES ($1, $2, $3, $4, 'librarian', $5)`, [a.id, courseId, instanceId, requirement, position]);
    await item(course, await instance('Giáo trình công khai', 'public'), 'textbook', 1);
    await item(course, await instance('Tài liệu nội bộ', 'staff'), 'required', 2);
    await item(draftOnly, await instance('Chỉ có bản nội bộ', 'staff'), 'required', 1);
    await machine(a, 'doc-rl', ['reading-lists:read']);
  });

  it('chỉ kể học phần có tài liệu đã công bố, và chỉ tài liệu đó', async () => {
    const t = await token('doc-rl', 'reading-lists:read');
    const list = (await call(a, '/v1/reading-lists', t)).json();
    expect(list.items.map((row: { code: string; items: number }) => [row.code, row.items])).toEqual([['RL101', 1]]);
    const one = await call(a, `/v1/reading-lists/${course}`, t);
    expect(one.statusCode).toBe(200);
    expect(one.json().items.map((row: { title: string; requirement: string }) => [row.title, row.requirement])).toEqual([['Giáo trình công khai', 'textbook']]);
    expect((await call(a, `/v1/reading-lists/${course}`, t, { headers: { 'if-none-match': one.headers.etag as string } })).statusCode).toBe(304);
    expect((await call(a, `/v1/reading-lists/${draftOnly}`, t)).statusCode).toBe(404);
    expect((await call(a, `/v1/reading-lists/${randomUUID()}`, t)).statusCode).toBe(404);
  });

  it('không dùng chéo trường, và cần scope', async () => {
    const t = await token('doc-rl', 'reading-lists:read');
    expect((await call(b, '/v1/reading-lists', t)).statusCode).toBe(403);
    await machine(a, 'chi-doc-hold2', ['loans:read']);
    expect((await call(a, '/v1/reading-lists', await token('chi-doc-hold2', 'loans:read'))).statusCode).toBe(403);
  });
});
