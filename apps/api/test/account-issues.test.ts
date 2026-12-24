import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type TestUser, TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AccountIssues } from '../src/modules/accounts/public.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Màn hình "Tài khoản chưa khớp" (docs/18, mục 18.3), gọi qua API như ứng dụng thủ thư.
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
interface Staff { readonly school: School; readonly token: string; readonly id: string }
let thu: Staff; // patron_records toàn trường A
let khac: Staff; // patron_records toàn trường A, người thứ hai
let coSo: Staff; // patron_records chỉ một cơ sở
let bienMuc: Staff; // cataloger
let truongB: Staff; // patron_records trường B

async function person(school: School, code: string, sub: string | null = null, status = 'active') {
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [school.id, code, sub, `Người ${code}`, status]);
  return rows[0].id as string;
}
async function staff(school: School, role: string, wholeSchool = true, client: 'admin' | 'web' = 'admin'): Promise<Staff> {
  const sub = randomUUID();
  const id = await person(school, `CB-${sub.slice(0, 6)}`, sub);
  const library = wholeSchool ? null : (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [school.id])).rows[0].id;
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, id, role, library]);
  return { school, id, token: await idp.accessToken(sub, `${client}-${school.slug}`) };
}
async function call(who: Staff, method: 'GET' | 'POST', path: string, body?: object) {
  const reply = await app.inject({
    method, url: `/v1/account-issues${path}`,
    headers: { host: who.school.host, authorization: `Bearer ${who.token}` }, ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: reply.statusCode < 500 ? reply.json() : reply.body };
}
/** Người dùng đăng nhập qua cổng bạn đọc. */
async function signIn(school: School, u: TestUser, claims: Record<string, unknown> = {}) {
  const reply = await app.inject({
    method: 'POST', url: '/v1/auth/link',
    headers: { host: school.host, authorization: `Bearer ${await idp.accessToken(u.sub, `web-${school.slug}`)}` },
    payload: { idToken: await idp.idToken(u, `web-${school.slug}`, claims) },
  });
  return reply.json().result as string;
}
const open = async (who: Staff) => (await call(who, 'GET', '')).body.issues as Record<string, any>[];
const subOf = async (code: string) => (await admin.query('SELECT idp_subject FROM iam.person WHERE external_id = $1', [code])).rows[0]?.idp_subject;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'ka'), await createSchool(admin, 'kb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [thu, khac, coSo, bienMuc, truongB] = [
    await staff(a, 'patron_records'), await staff(a, 'patron_records'), await staff(a, 'patron_records', false),
    await staff(a, 'cataloger'), await staff(b, 'patron_records'),
  ];
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Ai được xem và xử lý', () => {
  it('Chỉ patron_records toàn trường, ở ứng dụng thủ thư; trường khác không thấy gì', async () => {
    await signIn(a, { sub: randomUUID(), code: 'KHONG-CO-1' });
    expect((await open(thu)).map((i) => i.code)).toContain('KHONG-CO-1');
    expect((await call(coSo, 'GET', '')).status).toBe(403);
    expect((await call(bienMuc, 'GET', '')).status).toBe(403);
    expect((await call({ ...thu, token: (await staff(a, 'patron_records', true, 'web')).token }, 'GET', '')).status).toBe(403);
    expect((await open(truongB)).map((i) => i.code)).not.toContain('KHONG-CO-1');
    const [issue] = (await open(thu)).filter((i) => i.code === 'KHONG-CO-1');
    expect((await call(truongB, 'POST', `/${issue!.id}/dismiss`, { note: 'x' })).status).toBe(404);
  });
});

describe('Mã không có trong hồ sơ', () => {
  it('Đăng nhập nhiều lần chỉ một dòng; có tên và email để nhận ra; phòng đào tạo gửi dữ liệu thì tự đóng', async () => {
    const u = { sub: randomUUID(), code: 'SV-MOI', email: 'Moi@Truong.example' };
    expect(await signIn(a, u, { name: 'Nguyễn Văn Mới' })).toBe('not_found');
    expect(await signIn(a, u)).toBe('not_found');
    const mine = (await open(thu)).filter((i) => i.code === 'SV-MOI');
    expect(mine).toMatchObject([{ kind: 'not_found', name: 'Nguyễn Văn Mới', email: 'moi@truong.example', attempts: 2, owner: null }]);
    await person(a, 'SV-MOI');
    expect(await signIn(a, u)).toBe('linked');
    expect((await open(thu)).filter((i) => i.code === 'SV-MOI')).toEqual([]);
    const done = (await call(thu, 'GET', '?state=resolved')).body.issues.find((i: any) => i.code === 'SV-MOI');
    expect(done).toMatchObject({ resolution: 'auto_linked', resolvedBy: null, person: { name: 'Người SV-MOI', code: 'SV-MOI' } });
  });

  it('Mã trong tài khoản gõ sai: thủ thư tra đúng mã rồi nối; không nối vào hồ sơ đã có chủ, có vai trò, đã nghỉ hay của chính mình', async () => {
    const u = { sub: randomUUID(), code: 'SV-0O1' };
    await signIn(a, u);
    const [issue] = (await open(thu)).filter((i) => i.code === 'SV-0O1');
    const link = (code: unknown, who = thu) => call(who, 'POST', `/${issue!.id}/link`, { code });
    await person(a, 'SV-001');
    await person(a, 'SV-CO-CHU', randomUUID());
    await person(a, 'SV-NGHI', null, 'departed');
    const nhanVien = await person(a, 'CB-NV');
    await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, 'cataloger')`, [a.id, nhanVien]);
    const self = (await admin.query('SELECT external_id FROM iam.person WHERE id = $1', [thu.id])).rows[0].external_id;

    expect((await call(thu, 'GET', '/people?code=SV-001')).body.person).toEqual({ name: 'Người SV-001', code: 'SV-001', status: 'active', linked: false, staff: false });
    expect((await call(thu, 'GET', '/people?code=SV-00')).body.person).toBeNull(); // không tìm gần đúng
    expect((await call(thu, 'GET', `/people?code=${encodeURIComponent("' OR 1=1 --")}`)).status).toBe(422);
    expect((await link('KHONG-AI')).body.code).toBe('missing');
    expect((await link('SV-CO-CHU')).body.code).toBe('taken');
    expect((await link('SV-NGHI')).body.code).toBe('inactive');
    expect((await link('CB-NV')).body.code).toBe('staff');
    expect((await link(self)).body.code).toBe('self');
    expect(await subOf('SV-001')).toBeNull();

    const linked = await link('SV-001');
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({ resolution: 'linked', person: { code: 'SV-001' } });
    expect(await subOf('SV-001')).toBe(u.sub);
    expect((await link('SV-001', khac)).body.code).toBe('resolved'); // người thứ hai bấm sau
    expect(await signIn(a, u)).toBe('linked');
    const { rows } = await admin.query(`SELECT actor_id, resource, detail FROM platform.audit_log WHERE action = 'iam.account.linked_by_staff' AND tenant_id = $1`, [a.id]);
    expect(rows).toMatchObject([{ actor_id: thu.id, detail: { sub: u.sub, code: 'SV-0O1', person: 'SV-001' } }]);
  });
});

describe('Mã đã thuộc tài khoản đăng nhập khác', () => {
  it('Thủ thư đối chiếu giấy tờ rồi chuyển sang tài khoản mới; tài khoản cũ thành khách', async () => {
    const oldSub = randomUUID();
    await person(a, 'SV-DOI', oldSub);
    const fresh = { sub: randomUUID(), code: 'SV-DOI' };
    expect(await signIn(a, fresh, { name: 'Trần Thị Đổi' })).toBe('conflict');
    const [issue] = (await open(thu)).filter((i) => i.code === 'SV-DOI');
    expect(issue).toMatchObject({ kind: 'conflict', name: 'Trần Thị Đổi', owner: { name: 'Người SV-DOI', code: 'SV-DOI', linked: true, staff: false } });
    expect((await call(thu, 'POST', `/${issue!.id}/relink`, {})).status).toBe(422);
    const done = await call(thu, 'POST', `/${issue!.id}/relink`, { confirmed: true });
    expect(done.body).toMatchObject({ resolution: 'relinked', person: { code: 'SV-DOI' } });
    expect(await subOf('SV-DOI')).toBe(fresh.sub);
    expect(await signIn(a, { sub: oldSub, code: 'SV-DOI' })).toBe('conflict'); // tài khoản cũ không còn nối
    const { rows } = await admin.query(`SELECT detail FROM platform.audit_log WHERE action = 'iam.account.relinked' AND tenant_id = $1`, [a.id]);
    expect(rows).toEqual([{ detail: { sub: fresh.sub, previousSub: oldSub, code: 'SV-DOI' } }]);
  });

  it('Hồ sơ có vai trò nghiệp vụ thì không chuyển được ở đây; đóng lại phải ghi lý do', async () => {
    const staffSub = randomUUID();
    const id = await person(a, 'CB-VT', staffSub);
    await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, 'cataloger')`, [a.id, id]);
    await signIn(a, { sub: randomUUID(), code: 'CB-VT' });
    const [issue] = (await open(thu)).filter((i) => i.code === 'CB-VT');
    expect(issue!.owner.staff).toBe(true);
    expect((await call(thu, 'POST', `/${issue!.id}/relink`, { confirmed: true })).body.code).toBe('staff');
    expect(await subOf('CB-VT')).toBe(staffSub);
    expect((await call(thu, 'POST', `/${issue!.id}/dismiss`, { note: ' ' })).status).toBe(422);
    const closed = await call(thu, 'POST', `/${issue!.id}/dismiss`, { note: 'Đã gọi điện, người này dùng nhầm tài khoản của bạn' });
    expect(closed.body).toMatchObject({ resolution: 'dismissed', resolvedBy: expect.stringContaining('Người'), note: expect.stringContaining('nhầm') });
  });
});

it('Dòng đã xử lý quá 90 ngày thì worker xoá; dòng đang chờ thì giữ', async () => {
  await signIn(a, { sub: randomUUID(), code: 'SV-CU' });
  await signIn(a, { sub: randomUUID(), code: 'SV-CU-2' });
  await admin.query(`UPDATE iam.account_mismatch SET resolution = 'dismissed', resolved_at = now() - interval '91 days' WHERE code = 'SV-CU'`);
  await admin.query(`UPDATE iam.account_mismatch SET first_seen = now() - interval '200 days' WHERE code = 'SV-CU-2'`);
  const removed = await app.get(TenantContext).run(a, () => app.get(AccountIssues, { strict: false }).cleanUp());
  expect(removed).toBe(1);
  expect((await admin.query(`SELECT code FROM iam.account_mismatch WHERE code LIKE 'SV-CU%'`)).rows).toEqual([{ code: 'SV-CU-2' }]);
});
