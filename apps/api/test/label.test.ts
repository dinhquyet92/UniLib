// In nhãn và thẻ (docs/dac-ta/ill-nhan-authority.md, mục 3.2).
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
let instance: string;
const tokens: Record<string, string> = {};

async function call(path: string, token: string, school = a) {
  const reply = await app.inject({ method: 'GET', url: `/v1/labels${path}`, headers: { host: school.host, authorization: `Bearer ${token}` } });
  return { status: reply.statusCode, body: reply.json() };
}

async function staff(school: School, prefix: string, role: string, libraryId: string | null = null) {
  const code = `nh${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Nhân viên') RETURNING id`, [school.id, code]);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, id, role, libraryId]);
  return idp.accessToken(code, `${prefix}-admin`, { aut: 'APPLICATION_USER' });
}

async function item(library: string, callNumber: string | null, shelf: string | null, title?: string) {
  const inst = title
    ? (await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', $2, 'staff') RETURNING id`, [a.id, title])).rows[0].id
    : instance;
  const barcode = `NH-${randomUUID().slice(0, 12)}`;
  const { rows: [row] } = await admin.query(
    'INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, call_number, shelf) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [a.id, inst, library, barcode, callNumber, shelf]);
  return { id: row.id as string, barcode };
}

async function person(code: string | null, name: string, status = 'active', validTo: string | null = '2030-09-01') {
  const { rows: [row] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, full_name, status) VALUES ($1, $2, $3, $4) RETURNING id`, [a.id, code, name, status]);
  if (validTo) {
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, org_unit, valid) VALUES ($1, $2, 'undergraduate', NULL, daterange(current_date - 10, $3::date))`, [a.id, row.id, validTo]);
  }
  return row.id as string;
}

const audits = async (action: string) => (await admin.query(`SELECT detail FROM platform.audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY at DESC`, [a.id, action])).rows;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'nha'), await createSchool(admin, 'nhb')];
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  instance = (await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', $2, 'staff') RETURNING id`, [a.id, 'x'.repeat(80)])).rows[0].id;
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  tokens.cataloger = await staff(a, 'a', 'cataloger');
  tokens.catalogerSecond = await staff(a, 'a', 'cataloger', second);
  tokens.desk = await staff(a, 'a', 'circulation_desk');
  tokens.clerk = await staff(a, 'a', 'inventory_clerk');
  tokens.otherSchool = await staff(b, 'b', 'cataloger');
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Nhãn bản in', () => {
  it('Chọn theo mã, cắt nhan đề 60 ký tự, ghi audit không kèm mã', async () => {
    const one = await item(main, '005.1 NGU', 'A1');
    const reply = await call(`/items?ids=${one.id}`, tokens.cataloger!);
    expect(reply.status).toBe(200);
    expect(reply.body.labels).toHaveLength(1);
    const [label] = reply.body.labels;
    expect(reply.body).toHaveProperty('webBase');
    expect(label).toMatchObject({ instanceId: instance, barcode: one.barcode, callNumber: '005.1 NGU', shelf: 'A1' });
    expect(Array.from(label.title)).toHaveLength(60);
    expect(label.title.endsWith('…')).toBe(true);
    const [entry] = await audits('label.print');
    expect(entry!.detail).toEqual({ kind: 'items', count: 1, source: 'ids' });
  });

  it('Theo kệ và khoảng số gọi; theo danh sách mã vạch báo mã không có', async () => {
    const x = await item(main, '100.5 AAA', 'KE-NH1');
    const y = await item(main, '200.5 BBB', 'KE-NH1');
    await item(main, '300.5 CCC', 'KE-NH1');
    const range = await call(`/items?libraryId=${main}&shelf=KE-NH1&callFrom=100&callTo=200.5`, tokens.cataloger!);
    expect(range.body.labels.map((l: { barcode: string }) => l.barcode)).toEqual([x.barcode, y.barcode]);
    const pasted = await call(`/items?barcodes=${encodeURIComponent(`${x.barcode}\nKHONG-CO`)}`, tokens.cataloger!);
    expect(pasted.body.labels).toHaveLength(1);
    expect(pasted.body.missing).toEqual(['KHONG-CO']);
  });

  it('Chỉ cơ sở được phân công; trường khác không thấy', async () => {
    const here = await item(main, 'C1', null);
    const there = await item(second, 'C2', null);
    const q = `/items?ids=${here.id},${there.id}`;
    expect((await call(q, tokens.cataloger!)).body.labels).toHaveLength(2);
    expect((await call(q, tokens.catalogerSecond!)).body.labels.map((l: { barcode: string }) => l.barcode)).toEqual([there.barcode]);
    expect((await call(q, tokens.otherSchool!, b)).body.labels).toHaveLength(0);
  });

  it('Danh sách cơ sở theo phạm vi vai trò', async () => {
    expect((await call('/libraries', tokens.cataloger!)).body).toHaveLength(2);
    expect((await call('/libraries', tokens.catalogerSecond!)).body.map((l: { id: string }) => l.id)).toEqual([second]);
    expect((await call('/libraries', tokens.clerk!)).status).toBe(403);
  });

  it('Theo đợt kiểm kê: chỉ cuốn đã quét', async () => {
    const scanned = await item(main, 'K1', null);
    await item(main, 'K2', null);
    const clerk = (await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1 LIMIT 1`, [a.id])).rows[0].id;
    const session = (await admin.query(
      `INSERT INTO inventory.session (tenant_id, library_id, name, started_by) VALUES ($1, $2, 'Đợt nhãn', $3) RETURNING id`, [a.id, main, clerk])).rows[0].id;
    await admin.query(`INSERT INTO inventory.scan (tenant_id, session_id, code, item_id, scanned_by) VALUES ($1, $2, $3, $4, $5)`, [a.id, session, scanned.barcode, scanned.id, clerk]);
    const reply = await call(`/items?sessionId=${session}`, tokens.cataloger!);
    expect(reply.body.labels.map((l: { barcode: string }) => l.barcode)).toEqual([scanned.barcode]);
  });

  it('Quá 500 nhãn thì từ chối, chọn sai cách thì 422, thiếu vai trò thì 403', async () => {
    await admin.query(
      `INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf)
       SELECT $1, $2, $3, 'NHL-' || g, 'KE-LON' FROM generate_series(1, 501) g`, [a.id, instance, main]);
    const big = await call(`/items?libraryId=${main}&shelf=KE-LON`, tokens.cataloger!);
    expect(big.status).toBe(400);
    expect(big.body.code).toBe('too_many');
    expect((await call('/items', tokens.cataloger!)).status).toBe(422);
    expect((await call(`/items?ids=${randomUUID()}&libraryId=${main}`, tokens.cataloger!)).status).toBe(422);
    expect((await call(`/items?libraryId=${main}`, tokens.clerk!)).status).toBe(403);
  });
});

describe('Thẻ bạn đọc', () => {
  it('Tìm theo tên, ra mã, loại và hạn; chỉ quầy mới in', async () => {
    const id = await person('SVNH001', 'Nguyễn Thẻ Một');
    const reply = await call('/cards?q=Th%E1%BA%BB%20M%E1%BB%99t', tokens.desk!);
    expect(reply.status).toBe(200);
    expect(reply.body.cards).toEqual([{ id, code: 'SVNH001', name: 'Nguyễn Thẻ Một', kind: 'undergraduate', validTo: '2030-08-31' }]);
    expect((await audits('label.print')).some(({ detail }) => detail.kind === 'cards' && detail.count === 1)).toBe(true);
    expect((await call('/cards?q=Th%E1%BA%BB', tokens.cataloger!)).status).toBe(403);
  });

  it('Theo mã: người đã ngừng hoạt động thì 400 person_not_active, không in thẻ nào', async () => {
    const ok = await person('SVNH002', 'Thẻ Hai');
    const gone = await person('SVNH003', 'Thẻ Ba', 'suspended');
    const reply = await call(`/cards?ids=${ok},${gone}`, tokens.desk!);
    expect(reply.status).toBe(400);
    expect(reply.body.code).toBe('person_not_active');
    expect((await call(`/cards?ids=${ok}`, tokens.desk!)).body.cards).toHaveLength(1);
  });

  it('Tìm theo tên bỏ qua người ngừng hoạt động; q quá ngắn thì 422', async () => {
    await person('SVNH004', 'Zebra Treo', 'suspended');
    expect((await call('/cards?q=Zebra', tokens.desk!)).body.cards).toEqual([]);
    expect((await call('/cards?q=Z', tokens.desk!)).status).toBe(422);
  });

  it('Trường khác không thấy bạn đọc của trường này', async () => {
    const id = await person('SVNH005', 'Riêng Tư');
    const other = await staff(b, 'b', 'circulation_desk');
    const reply = await call(`/cards?ids=${id}`, other, b);
    expect(reply.status).toBe(400);
  });
});
