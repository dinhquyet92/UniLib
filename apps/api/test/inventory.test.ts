// Kiểm kê kho (docs/dac-ta/inventory.md, mục 5).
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
let clerk: string;
let clerkSecond: string;

async function call(path: string, token: string, payload?: object, school = a, method?: 'DELETE') {
  const reply = await app.inject({
    method: method ?? (payload ? 'POST' : 'GET'), url: `/v1/inventory/sessions${path}`,
    headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }),
  });
  const json = String(reply.headers['content-type']).includes('json');
  return { status: reply.statusCode, body: json ? reply.json() : null, text: reply.body };
}

async function staff(school: School, prefix: string, role: string, libraryId: string | null = null) {
  const code = `kk${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người kiểm') RETURNING id`, [school.id, code]);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, id, role, libraryId]);
  return idp.accessToken(code, `${prefix}-admin`, { aut: 'APPLICATION_USER' });
}

async function book(shelf: string | null, { library = main, condition = 'normal', rfid = null as string | null, title = 'Vật lý' } = {}) {
  const { rows: [{ id }] } = await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', $2, 'staff') RETURNING id`, [a.id, title]);
  const barcode = `KK-${randomUUID().slice(0, 12)}`;
  const { rows: [item] } = await admin.query(
    'INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf, condition, rfid_uid) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    [a.id, id, library, barcode, shelf, condition, rfid]);
  return { barcode, id: item.id as string };
}

async function loan(itemId: string, returned = false) {
  const { rows: [person] } = await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id]);
  await admin.query(
    `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot, returned_at, outcome)
     VALUES ($1, $2, $3, $4, now() + interval '7 days', '{}', $5, $6)`,
    [a.id, itemId, person.id, main, returned ? new Date(Date.now() + 1000) : null, returned ? 'returned' : null]);
}

const open = async (name: string, shelfPrefix?: string, libraryId = main, token = clerk) =>
  call('', token, { libraryId, name, ...(shelfPrefix !== undefined && { shelfPrefix }) });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'kka'), await createSchool(admin, 'kkb')];
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  clerk = await staff(a, 'a', 'inventory_clerk');
  clerkSecond = await staff(a, 'a', 'inventory_clerk', second);
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Kiểm kê', () => {
  it('Quét, chốt, ra đúng từng loại chênh lệch', async () => {
    const rfid = `E004${randomUUID().slice(0, 12)}`;
    const ok = await book('A1-01');
    const tagged = await book('A1-01', { rfid });
    const misplaced = await book('A1-02');
    const missing = await book('A1-03', { title: '=HYPERLINK("x")' });
    const lentOnShelf = await book('A1-01');
    await loan(lentOnShelf.id);
    const lentAway = await book('A1-01');
    await loan(lentAway.id);
    const lost = await book('A1-01', { condition: 'lost' });
    const elsewhere = await book('A1-01', { library: second });
    const outside = await book('B9-01');
    const notScannedOutside = await book('B9-02');

    const { status, body: { id } } = await open('Kệ A1', 'a1-');
    expect(status).toBe(201);
    expect((await open('Trùng phạm vi', 'a1-')).status).toBe(409);
    const scans = await call(`/${id}/scans`, clerk, {
      shelf: 'A1-01',
      codes: [ok.barcode, ` ${rfid} `, tagged.barcode, misplaced.barcode, lentOnShelf.barcode, lost.barcode, elsewhere.barcode, outside.barcode, 'LA-LUNG'],
    });
    expect(scans.status).toBe(200);
    const kinds = Object.fromEntries(scans.body.results.map((r: { code: string; kind: string | null }) => [r.code, r.kind]));
    expect(kinds).toEqual({
      [ok.barcode]: null, [rfid]: null, [tagged.barcode]: null, [misplaced.barcode]: 'misplaced', [lentOnShelf.barcode]: 'on_loan',
      [lost.barcode]: 'lost_found', [elsewhere.barcode]: 'wrong_library', [outside.barcode]: 'misplaced', 'LA-LUNG': 'unknown',
    });

    const during = await call(`/${id}`, clerk);
    // Đáng lẽ trên kệ: ok, tagged, misplaced, missing.
    expect(during.body.progress).toEqual({ scanned: 9, expected: 4, found: 3 });
    expect(during.body.findings).toEqual([]);
    expect((await call(`/${id}/export`, clerk)).status).toBe(409);

    const closed = await call(`/${id}/close`, clerk, {});
    expect(closed.status).toBe(200);
    expect(closed.body.counts).toEqual({ missing: 1, misplaced: 2, on_loan: 1, lost_found: 1, wrong_library: 1, unknown: 1 });
    const after = await call(`/${id}`, clerk);
    expect(after.body.progress).toEqual({ scanned: 9, expected: 4, found: 3 });
    const found = after.body.findings.find((f: { kind: string }) => f.kind === 'missing');
    expect(found).toMatchObject({ code: missing.barcode, expectedShelf: 'A1-03' });
    expect(after.body.findings.map((f: { code: string }) => f.code)).not.toContain(notScannedOutside.barcode);

    const csv = await call(`/${id}/export`, clerk);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(`"'=HYPERLINK(""x"")"`); // Excel không chạy công thức

    expect((await call(`/${id}/scans`, clerk, { codes: [missing.barcode] })).body.code).toBe('closed');
    expect((await call(`/${id}/close`, clerk, {})).body.code).toBe('closed');
    const { rows } = await admin.query(`SELECT data FROM platform.outbox WHERE subject = $1`, [`inventory/${id}`]);
    expect(rows).toEqual([{ data: { libraryId: main, counts: closed.body.counts } }]);
  });

  it('Vừa trả sau khi mở đợt thì chưa tính là thất lạc; quét lại cập nhật kệ; không lệch thì không phát sự kiện', async () => {
    const stays = await book('C1-01');
    const returned = await book('C1-01');
    const { body: { id } } = await open('Kệ C1', 'C1-');
    await loan(returned.id, true);
    expect((await call(`/${id}/scans`, clerk, { shelf: 'C9', codes: [stays.barcode] })).body.results[0].kind).toBe('misplaced');
    expect((await call(`/${id}/scans`, clerk, { shelf: 'c1-01', codes: [stays.barcode, stays.barcode] })).body.results).toEqual([
      expect.objectContaining({ code: stays.barcode, kind: null, shelf: 'c1-01' }),
    ]);
    expect((await call(`/${id}/close`, clerk, {})).body.counts).toEqual({});
    const { rows } = await admin.query(`SELECT 1 FROM platform.outbox WHERE subject = $1`, [`inventory/${id}`]);
    expect(rows).toEqual([]);
  });

  it('Phạm vi theo cơ sở; trường khác và vai trò khác không xem được', async () => {
    const { body: { id } } = await open('Cả cơ sở', undefined, main);
    expect((await open('x', undefined, main, clerkSecond)).status).toBe(403);
    expect((await call(`/${id}`, clerkSecond)).status).toBe(404);
    expect((await call(`/${id}/scans`, clerkSecond, { codes: ['x'] })).status).toBe(404);
    expect((await call(`/${id}/close`, clerkSecond, {})).status).toBe(404);
    const list = await call('', clerkSecond);
    expect(list.body.libraries.map((l: { id: string }) => l.id)).toEqual([second]);
    expect(list.body.sessions).toEqual([]);
    expect((await call('', await staff(a, 'a', 'tenant_admin'))).status).toBe(403);
    expect((await call('', await staff(a, 'a', 'circulation_manager'))).status).toBe(403);
    expect((await call(`/${id}`, await staff(b, 'b', 'inventory_clerk'), undefined, b)).status).toBe(404);
  });

  it('Mở nhầm thì huỷ được khi chưa chốt, không sinh chênh lệch hay sự kiện', async () => {
    await book('H1-01');
    const { body: { id } } = await open('Mở nhầm', 'H1-');
    await call(`/${id}/scans`, clerk, { codes: ['x'] });
    expect((await call(`/${id}`, clerkSecond, undefined, a, 'DELETE')).status).toBe(404);
    expect((await call(`/${id}`, clerk, undefined, a, 'DELETE')).status).toBe(200);
    expect((await call(`/${id}`, clerk)).status).toBe(404);
    expect((await admin.query(`SELECT 1 FROM platform.outbox WHERE subject = $1`, [`inventory/${id}`])).rows).toEqual([]);
    const done = await open('Đã chốt', 'H1-');
    await call(`/${done.body.id}/close`, clerk, {});
    expect((await call(`/${done.body.id}`, clerk, undefined, a, 'DELETE')).body.code).toBe('closed');
  });

  it('Kiểm dữ liệu gõ vào', async () => {
    expect((await call('', clerk, { libraryId: 'x', name: ' ' })).body.fields).toEqual({ libraryId: expect.any(String), name: expect.any(String) });
    const { body: { id } } = await open('Kiểm mã', 'Z-');
    for (const codes of [[], [''], Array.from({ length: 501 }, (_, i) => `m${i}`), ['x'.repeat(129)], ['a\u0000']]) {
      expect((await call(`/${id}/scans`, clerk, { codes })).status).toBe(422);
    }
  });
});
