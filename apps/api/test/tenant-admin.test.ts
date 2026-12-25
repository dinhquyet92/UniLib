import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

// Phân quyền và cấu hình đăng nhập của quản trị trường (docs/18, mục 18.4), gọi qua API như ứng dụng thủ thư.
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let c: School; // riêng cho phần đổi cấu hình đăng nhập
interface Staff { readonly school: School; readonly token: string; readonly id: string; readonly code: string }
let quanTri: Staff;
let quanTri2: Staff;
let bienMuc: Staff;
let quanTriB: Staff;

const oidc = (school: School) => ({ issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code', second_factors: ['totp'] });
async function person(school: School, code: string, sub: string | null = null, status = 'active') {
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [school.id, code, sub, `Người ${code}`, status]);
  return rows[0].id as string;
}
async function staff(school: School, role: string, client: 'admin' | 'web' = 'admin'): Promise<Staff> {
  const sub = randomUUID();
  const code = `CB-${sub.slice(0, 6)}`;
  const id = await person(school, code, sub);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { school, id, code, token: await idp.accessToken(sub, `${client}-${school.slug}`) };
}
async function call(who: Staff, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object) {
  const reply = await app.inject({
    method, url: `/v1/tenant-admin/${path}`,
    headers: { host: who.school.host, authorization: `Bearer ${who.token}` }, ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const grantsOf = async (school: School, code: string) => (await admin.query(
  `SELECT g.role, g.library_id, g.expires_at, g.granted_by FROM iam.role_grant g JOIN iam.person p ON p.id = g.person_id
    WHERE p.tenant_id = $1 AND p.external_id = $2 ORDER BY role`, [school.id, code])).rows;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b, c] = [await createSchool(admin, 'qa'), await createSchool(admin, 'qb'), await createSchool(admin, 'qc')];
  for (const school of [a, b, c]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, oidc(school)]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [quanTri, quanTri2, bienMuc, quanTriB] = [await staff(a, 'tenant_admin'), await staff(a, 'tenant_admin'), await staff(a, 'cataloger'), await staff(b, 'tenant_admin')];
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Phân quyền', () => {
  it('Chỉ quản trị trường, ở ứng dụng thủ thư; thấy người giữ vai trò của trường mình, không thấy trường khác', async () => {
    expect((await call(bienMuc, 'GET', 'roles')).status).toBe(403);
    expect((await call({ ...quanTri, token: (await staff(a, 'tenant_admin', 'web')).token }, 'GET', 'roles')).status).toBe(403);
    const { body } = await call(quanTri, 'GET', 'roles');
    expect(body.roles.map((r: { role: string }) => r.role)).toContain('patron_records');
    expect(body.libraries).toHaveLength(1);
    const codes = body.grants.map((g: { person: { code: string } }) => g.person.code);
    expect(codes).toEqual(expect.arrayContaining([quanTri.code, quanTri2.code, bienMuc.code]));
    expect(codes).not.toContain(quanTriB.code);
    expect(body.grants.find((g: { person: { code: string } }) => g.person.code === quanTri.code).mine).toBe(true);
    // Quản trị trường không tự có quyền nghiệp vụ
    const records = await app.inject({ url: '/v1/cataloging/records', headers: { host: a.host, authorization: `Bearer ${quanTri.token}` } });
    expect(records.statusCode).toBe(403);
  });

  it('Cấp vai trò: tra đúng mã, có thể giới hạn cơ sở và đặt hạn; không tự cấp cho mình, không cấp trùng, kiểm từng mục', async () => {
    await person(a, 'NV-1');
    await person(a, 'NV-NGHI', null, 'departed');
    const library = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
    expect((await call(quanTri, 'GET', 'people?code=NV-1')).body.person).toEqual({ name: 'Người NV-1', code: 'NV-1', status: 'active', linked: false });
    expect((await call(quanTri, 'GET', 'people?code=NV')).body.person).toBeNull();

    const grant = (body: object, who = quanTri) => call(who, 'POST', 'roles', body);
    expect((await grant({ code: 'NV-1', role: 'superuser' })).body.fields).toEqual({ role: 'Hãy chọn vai trò' });
    expect((await grant({ code: 'KHONG-CO', role: 'cataloger' })).body.fields.code).toMatch(/Không có hồ sơ/);
    expect((await grant({ code: 'NV-1', role: 'patron_records', libraryId: library })).body.fields.libraryId).toMatch(/cả trường/);
    expect((await grant({ code: 'NV-1', role: 'cataloger', expiresOn: '2020-01-01' })).body.fields.expiresOn).toMatch(/từ hôm nay/);
    expect((await grant({ code: quanTri.code, role: 'cataloger' })).body.code).toBe('self');
    expect((await grant({ code: 'NV-NGHI', role: 'cataloger' })).body.code).toBe('inactive');

    const made = await grant({ code: 'NV-1', role: 'cataloger', libraryId: library, expiresOn: '2030-12-31' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ role: 'cataloger', person: { code: 'NV-1' }, library: { id: library }, expired: false, grantedBy: `Người ${quanTri.code}` });
    expect(new Date(made.body.expiresAt).toISOString()).toBe('2030-12-31T17:00:00.000Z'); // hết ngày theo giờ Việt Nam
    expect((await grant({ code: 'NV-1', role: 'cataloger', libraryId: library })).body.code).toBe('exists');
    expect((await grant({ code: 'NV-1', role: 'patron_records' })).status).toBe(201);
    expect(await grantsOf(a, 'NV-1')).toMatchObject([{ role: 'cataloger', library_id: library, granted_by: quanTri.id }, { role: 'patron_records', library_id: null }]);
    expect((await grant({ code: 'NV-1', role: 'cataloger' }, quanTriB)).body.fields.code).toMatch(/Không có hồ sơ/); // trường khác
    const { rows } = await admin.query(`SELECT detail FROM platform.audit_log WHERE action = 'iam.role.granted' AND tenant_id = $1 ORDER BY at`, [a.id]);
    expect(rows.map((r) => r.detail.role)).toEqual(['cataloger', 'patron_records']);
  });

  it('Thu hồi: có hiệu lực ngay; không thu hồi được quản trị trường cuối cùng, kể cả khi hai người thu hồi của nhau cùng lúc', async () => {
    const list = async () => (await call(quanTri, 'GET', 'roles')).body.grants as { id: string; role: string; person: { code: string } }[];
    const target = (await list()).find((g) => g.person.code === bienMuc.code)!;
    expect((await call(quanTri, 'POST', `roles/${target.id}/revoke`)).status).toBe(200);
    expect((await call(bienMuc, 'GET', 'roles')).status).toBe(403);
    const records = await app.inject({ url: '/v1/cataloging/records', headers: { host: a.host, authorization: `Bearer ${bienMuc.token}` } });
    expect(records.statusCode).toBe(403);
    expect((await call(quanTriB, 'POST', `roles/${(await list())[0]!.id}/revoke`)).status).toBe(404);

    const admins = (await list()).filter((g) => g.role === 'tenant_admin' && [quanTri.code, quanTri2.code].includes(g.person.code));
    const mineId = admins.find((g) => g.person.code === quanTri.code)!.id;
    const otherId = admins.find((g) => g.person.code === quanTri2.code)!.id;
    // Các quản trị trường khác do bài thử tạo (người dùng web ở bài thử đầu) cũng tính, nên thu hồi họ trước.
    for (const g of (await list()).filter((g) => g.role === 'tenant_admin' && ![mineId, otherId].includes(g.id))) {
      expect((await call(quanTri, 'POST', `roles/${g.id}/revoke`)).status).toBe(200);
    }
    // Người thua có thể bị chặn ngay từ cửa (403, vì vừa mất vai trò) hoặc ở bước đếm (409); trường luôn còn một người.
    const both = await Promise.all([call(quanTri, 'POST', `roles/${otherId}/revoke`), call(quanTri2, 'POST', `roles/${mineId}/revoke`)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect(both.find((r) => r.status !== 200)!.status).toBeOneOf([403, 409]);
    const { rows } = await admin.query(`SELECT id FROM iam.role_grant WHERE tenant_id = $1 AND role = 'tenant_admin'`, [a.id]);
    expect(rows).toHaveLength(1);
    const last = rows[0].id === mineId ? quanTri : quanTri2;
    const self = await call(last, 'POST', `roles/${rows[0].id}/revoke`);
    expect(self.body.code).toBe('last_admin');
  });

  // Bài trên gọi hai yêu cầu cùng lúc nhưng ít khi trúng đúng thời điểm. Ở đây giữ trước một dòng quyền để cả hai dừng giữa chừng.
  it('Hai quản trị thu hồi quyền của nhau cùng lúc: không khoá chết, một người được, người kia bị báo quản trị cuối cùng', async () => {
    const school = await createSchool(admin, 'qd');
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, oidc(school)]);
    const [x, y] = [await staff(school, 'tenant_admin'), await staff(school, 'tenant_admin')];
    const grantId = async (who: Staff) => (await admin.query('SELECT id FROM iam.role_grant WHERE person_id = $1', [who.id])).rows[0].id as string;
    const [ofX, ofY] = [await grantId(x), await grantId(y)];
    const waiting = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        const { rows } = await admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        if (rows[0].n >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Không thấy ${n} yêu cầu đang chờ khoá`);
    };
    const holder = await admin.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM iam.role_grant WHERE id = $1 FOR UPDATE', [ofX]);
      const first = call(y, 'POST', `roles/${ofX}/revoke`);
      await waiting(1);
      const second = call(x, 'POST', `roles/${ofY}/revoke`);
      await waiting(2);
      await holder.query('ROLLBACK');
      expect((await Promise.all([first, second])).map((r) => r.status).sort()).toEqual([200, 409]);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    const { rows } = await admin.query(`SELECT 1 FROM iam.role_grant WHERE tenant_id = $1 AND role = 'tenant_admin'`, [school.id]);
    expect(rows).toHaveLength(1);
  });
});

describe('Cấu hình đăng nhập', () => {
  let quanTriC: Staff;
  beforeAll(async () => {
    quanTriC = await staff(c, 'tenant_admin');
  });

  it('Xem được; sửa phải đúng phiên bản, đúng dạng; đổi máy chủ định danh phải xác nhận; có nhật ký; trường khác không đổi', async () => {
    const view = (await call(quanTriC, 'GET', 'login')).body;
    expect(view).toMatchObject({ issuer: idp.issuer, webClientId: `web-${c.slug}`, adminClientId: `admin-${c.slug}`, codeClaim: 'student_code', scope: 'openid profile email', secondFactors: ['totp'] });
    expect(JSON.stringify(view)).not.toMatch(/secret/i);
    const save = (change: object) => call(quanTriC, 'PUT', 'login', { ...view, ...change });

    expect((await save({ version: 'cu' })).body.code).toBe('stale');
    const bad = (await save({ issuer: 'ftp://x.example', webClientId: '', scope: 'profile', secondFactors: [] })).body.fields;
    expect(Object.keys(bad).sort()).toEqual(['issuer', 'scope', 'secondFactors', 'webClientId']);
    expect((await save({ codeClaim: 'ma"sv' })).body.fields.codeClaim).toMatch(/chỉ gồm/);

    // Đổi claim không ảnh hưởng ai đang đăng nhập: không cần xác nhận
    const claim = await save({ codeClaim: 'ma_sv', scope: 'openid profile email ma_sv' });
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({ codeClaim: 'ma_sv', changed: ['code_claim', 'scope'] });

    const fresh = (await call(quanTriC, 'GET', 'login')).body;
    const risky = { ...fresh, issuer: 'https://dangnhap.moi.example/oauth2/token', secondFactors: ['totp', 'fido'] };
    expect((await call(quanTriC, 'PUT', 'login', risky)).body.fields.confirmed).toMatch(/đăng nhập lại/);
    const done = await call(quanTriC, 'PUT', 'login', { ...risky, confirmed: true });
    expect(done.body).toMatchObject({ issuer: 'https://dangnhap.moi.example/oauth2/token', changed: ['issuer', 'second_factors'] });
    expect((await call(quanTriC, 'PUT', 'login', { ...risky, confirmed: true })).body.code).toBe('stale'); // bản đã cũ
    // Lưu tiếp ngay bằng phiên bản vừa nhận, không cần tải lại trang
    const again = await call(quanTriC, 'PUT', 'login', { ...done.body, codeClaim: 'student_code' });
    expect(again.body).toMatchObject({ codeClaim: 'student_code', changed: ['code_claim'] });
    await call(quanTriC, 'PUT', 'login', { ...again.body, codeClaim: 'ma_sv' });

    const { rows } = await admin.query(`SELECT tenant_id, config FROM tenancy.integration WHERE kind = 'oidc' AND tenant_id = ANY($1)`, [[a.id, c.id]]);
    expect(rows.find((r) => r.tenant_id === c.id).config).toEqual({
      issuer: 'https://dangnhap.moi.example/oauth2/token', web_client_id: `web-${c.slug}`, admin_client_id: `admin-${c.slug}`,
      code_claim: 'ma_sv', scope: 'openid profile email ma_sv', second_factors: ['totp', 'fido'],
    });
    expect(rows.find((r) => r.tenant_id === a.id).config.issuer).toBe(idp.issuer);
    const log = await admin.query(`SELECT actor_id, detail FROM platform.audit_log WHERE action = 'tenancy.login.updated' AND tenant_id = $1 ORDER BY at`, [c.id]);
    expect(log.rows.map((r) => r.detail.changed)).toEqual([['code_claim', 'scope'], ['issuer', 'second_factors'], ['code_claim'], ['code_claim']]);
    expect(log.rows[1].detail.before.issuer).toBe(idp.issuer);
  });
});
