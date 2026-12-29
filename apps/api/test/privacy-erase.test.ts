// Xoá và ẩn danh dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.3): hai người duyệt, không sinh lại, giữ phần phải giữ.
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
let secrets: string;

interface User { id: string; code: string; token: string; school: School }
async function person(school: School, role?: string, status = 'active'): Promise<User> {
  const code = `er${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, email, status) VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`,
    [school.id, code, `Người ${code}`, `${code}@example.test`, status]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { id, code, school, token: await idp.accessToken(code, role ? 'admin' : 'web') };
}
async function call(who: User, method: 'GET' | 'POST', path: string, payload?: object) {
  const reply = await app.inject({ method, url: `/v1/${path}`, ...(payload && { payload }), headers: { host: who.school.host, authorization: `Bearer ${who.token}` } });
  return { status: reply.statusCode, body: reply.body && String(reply.headers['content-type']).includes('json') ? reply.json() : null };
}
const flag = (school: School) => admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'privacy_requests', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`, [school.id]);
/** Đăng nhập lần đầu bằng một mã: nối được hồ sơ thì thôi, không thì vào danh sách chưa khớp. */
async function signIn(school: School, code: string): Promise<string> {
  const user = { sub: randomUUID(), code, email: `${code}@truong.example` };
  const reply = await app.inject({
    method: 'POST', url: '/v1/auth/link',
    headers: { host: school.host, authorization: `Bearer ${await idp.accessToken(user.sub, 'web')}` },
    payload: { idToken: await idp.idToken(user, 'web') },
  });
  return reply.json().result as string;
}
const count = async (sqlText: string, ...values: unknown[]) => Number((await admin.query(sqlText, values)).rows[0].n);

/** Một người đã rời trường, có dữ liệu ở nhiều nơi. */
async function leaver(school: School) {
  const p = await person(school, undefined, 'departed');
  const lib = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1 LIMIT 1', [school.id])).rows[0].id;
  const item = (await admin.query('SELECT id FROM catalog.item WHERE tenant_id = $1 LIMIT 1', [school.id])).rows[0].id;
  await admin.query(
    `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, checked_out_at, due_at, returned_at, outcome, rule_snapshot)
     VALUES ($1, $2, $3, $4, now() - interval '20 days', now() - interval '6 days', now() - interval '10 days', 'returned', '{}')`, [school.id, item, p.id, lib]);
  await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 5000), ($1, $2, 'payment', -5000)`, [school.id, p.id]);
  await admin.query(`INSERT INTO notification.message (tenant_id, person_id, template, status, finished_at) VALUES ($1, $2, 'due_soon', 'sent', now())`, [school.id, p.id]);
  await admin.query(`INSERT INTO engagement.shelf (tenant_id, person_id, name) VALUES ($1, $2, 'Để đọc')`, [school.id, p.id]);
  // Một yêu cầu liên thư viện đã đóng và một yêu cầu chưa ai xử lý.
  await admin.query(
    `INSERT INTO ill.request (tenant_id, role, kind, state, person_id, title, note, request_key, closed_at)
     VALUES ($1, 'borrower', 'loan', 'requested', $2, 'Sách A', 'ghi chú riêng', $3, NULL), ($1, 'borrower', 'loan', 'requested', $2, 'Sách B', NULL, $4, NULL)`,
    [school.id, p.id, `k1${randomUUID().slice(0, 12)}`, `k2${randomUUID().slice(0, 12)}`]);
  await admin.query(`UPDATE ill.request SET state = 'cancelled', reason = 'huỷ', closed_at = now() WHERE tenant_id = $1 AND person_id = $2 AND title = 'Sách A'`, [school.id, p.id]);
  return p;
}
/** Người đã rời trường không đăng nhập được: thủ thư ghi giúp tại quầy. */
const askErase = (who: User, desk: User) => call(desk, 'POST', 'privacy/requests', { code: who.code, kind: 'erase', detail: 'Xoá giúp tôi' });
async function approveBy(request: string, first: User, second: User) {
  const v = async () => (await call(first, 'GET', `privacy/requests/${request}`)).body.request.version as number;
  expect((await call(first, 'POST', `privacy/requests/${request}/erase/propose`, { version: await v() })).status).toBe(200);
  return { v, second };
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'era'), await createSchool(admin, 'erb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await flag(school);
  }
  secrets = await mkdtemp(join(tmpdir(), 'unilib-privacy-'));
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1', SECRETS_DIR: secrets });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Xoá dữ liệu cá nhân', () => {
  it('Chưa có khoá privacy-key thì dừng ngay ở bước xin duyệt, chưa đụng dữ liệu nào', async () => {
    const [p, one] = [await leaver(a), await person(a, 'privacy_officer')];
    const made = await askErase(p, one);
    expect(made.status).toBe(201);
    const stop = await call(one, 'POST', `privacy/requests/${made.body.id}/erase/propose`, { version: made.body.version });
    expect(stop.status).toBe(409);
    expect(await count(`SELECT count(*) AS n FROM engagement.shelf WHERE person_id = $1`, p.id)).toBe(1);
    await writeFile(join(secrets, 'privacy-key'), 'khoa-thu-nghiem-rat-dai-khong-xoay-0123456789');
  });

  it('Hai người duyệt: người xin không tự duyệt; người thứ hai duyệt thì xoá, giữ sổ phí, ẩn danh lượt mượn, không đụng người khác hay trường khác', async () => {
    const [p, other, foreign] = [await leaver(a), await leaver(a), await leaver(b)];
    const [one, two, plain] = [await person(a, 'privacy_officer'), await person(a, 'privacy_officer'), await person(a)];
    const made = await askErase(p, one);
    const id = made.body.id as string;
    // Chỉ người phụ trách vào được hàng chờ.
    expect((await call(plain, 'GET', 'privacy/requests')).status).toBe(403);
    expect((await call(await person(a, 'tenant_admin'), 'GET', 'privacy/requests')).status).toBe(403);
    expect((await call(foreign.school === b ? await person(b, 'privacy_officer') : one, 'GET', `privacy/requests/${id}`)).status).toBe(404);
    const { v } = await approveBy(id, one, two);
    expect((await call(one, 'POST', `privacy/requests/${id}/erase/approve`, { version: await v() })).status).toBe(409); // cùng người
    expect((await call(two, 'POST', `privacy/requests/${id}/erase/approve`, { version: 1 })).status).toBe(409); // phiên bản cũ
    const done = await call(two, 'POST', `privacy/requests/${id}/erase/approve`, { version: await v() });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ state: 'done' });

    expect((await admin.query(`SELECT full_name, email, external_id, idp_subject, status FROM iam.person WHERE id = $1`, [p.id])).rows[0])
      .toEqual({ full_name: 'Người dùng đã xoá', email: null, external_id: null, idp_subject: null, status: 'erased' });
    expect(await count(`SELECT count(*) AS n FROM engagement.shelf WHERE person_id = $1`, p.id)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM notification.message WHERE person_id = $1`, p.id)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM circulation.ledger WHERE person_id = $1`, p.id)).toBe(2); // giữ
    expect(await count(`SELECT count(*) AS n FROM circulation.loan WHERE person_id = $1`, p.id)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM ill.request WHERE person_id = $1`, p.id)).toBe(0); // liên thư viện: đã bỏ liên kết
    expect(await count(`SELECT count(*) AS n FROM ill.request WHERE person_id IS NULL AND anonymized_at IS NOT NULL AND note IS NOT NULL AND tenant_id = $1`, a.id)).toBe(0); // lời ghi đã xoá
    expect(await count(`SELECT count(*) AS n FROM privacy.erased_identity WHERE tenant_id = $1`, a.id)).toBeGreaterThan(0);
    // Người khác cùng trường và người trường khác còn nguyên.
    for (const keep of [other, foreign]) {
      expect(await count(`SELECT count(*) AS n FROM engagement.shelf WHERE person_id = $1`, keep.id)).toBe(1);
      expect(await count(`SELECT count(*) AS n FROM circulation.loan WHERE person_id = $1`, keep.id)).toBe(1);
      expect((await admin.query(`SELECT status FROM iam.person WHERE id = $1`, [keep.id])).rows[0].status).toBe('departed');
    }
    // Chạy lại không được: yêu cầu đã đóng.
    expect((await call(two, 'POST', `privacy/requests/${id}/erase/approve`, { version: await v() })).status).toBe(409);
    // Nhật ký chỉ có số lượng.
    const log = (await admin.query(`SELECT detail FROM platform.audit_log WHERE action = 'privacy.request.erased' AND resource = $1`, [id])).rows;
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log[0].detail)).not.toContain(p.code);
  });

  it('Không sinh lại hồ sơ: đăng nhập bằng mã đã xoá không ghi tên, email vào danh sách chưa khớp', async () => {
    const p = await leaver(a);
    const [one, two] = [await person(a, 'privacy_officer'), await person(a, 'privacy_officer')];
    const id = (await askErase(p, one)).body.id as string;
    const { v } = await approveBy(id, one, two);
    expect((await call(two, 'POST', `privacy/requests/${id}/erase/approve`, { version: await v() })).status).toBe(200);
    expect(await signIn(a, p.code)).toBe('not_found');
    expect(await count(`SELECT count(*) AS n FROM iam.account_mismatch WHERE tenant_id = $1 AND code = $2`, a.id, p.code)).toBe(0);
    // Đối chứng: mã lạ chưa từng xoá thì được ghi.
    const stranger = `xx${randomUUID().slice(0, 8)}`;
    expect(await signIn(a, stranger)).toBe('not_found');
    expect(await count(`SELECT count(*) AS n FROM iam.account_mismatch WHERE tenant_id = $1 AND code = $2`, a.id, stranger)).toBe(1);
    // Gỡ dấu thì đăng nhập lại được ghi như mã lạ.
    expect((await call(one, 'POST', 'privacy/identities/unmark', { code: p.code })).status).toBe(200);
    expect(await signIn(a, p.code)).toBe('not_found');
    expect(await count(`SELECT count(*) AS n FROM iam.account_mismatch WHERE tenant_id = $1 AND code = $2`, a.id, p.code)).toBe(1);
  });

  it('Còn nghĩa vụ hoặc còn học: chỉ xoá phần tuỳ chọn, hồ sơ và dữ liệu phải giữ còn nguyên, yêu cầu ghi "một phần"', async () => {
    const p = await leaver(a);
    await admin.query(`UPDATE iam.person SET status = 'active' WHERE id = $1`, [p.id]); // vẫn đang học
    const [one, two] = [await person(a, 'privacy_officer'), await person(a, 'privacy_officer')];
    const id = (await askErase(p, one)).body.id as string;
    const detail = await call(one, 'GET', `privacy/requests/${id}`);
    expect(detail.body.canErase).toBe(false);
    const { v } = await approveBy(id, one, two);
    const done = await call(two, 'POST', `privacy/requests/${id}/erase/approve`, { version: await v() });
    expect(done.body).toMatchObject({ state: 'partial' });
    expect(done.body.outcome).toContain('Đã xoá phần bạn tự chọn dùng');
    expect((await admin.query(`SELECT status, external_id FROM iam.person WHERE id = $1`, [p.id])).rows[0]).toEqual({ status: 'active', external_id: p.code });
    expect(await count(`SELECT count(*) AS n FROM engagement.shelf WHERE person_id = $1`, p.id)).toBe(0); // tuỳ chọn: xoá
    expect(await count(`SELECT count(*) AS n FROM circulation.loan WHERE person_id = $1`, p.id)).toBe(1); // phải giữ
    expect(await count(`SELECT count(*) AS n FROM privacy.erased_identity WHERE request_id = $1`, id)).toBe(0);
  });

  it('CSDL ép hai người khác nhau; người phụ trách không tự xử lý yêu cầu của mình', async () => {
    const [p, one] = [await leaver(a), await person(a, 'privacy_officer')];
    const id = (await askErase(p, one)).body.id as string;
    await expect(admin.query(`UPDATE privacy.request SET erase_requested_by = $2, erase_approved_by = $2 WHERE id = $1`, [id, one.id])).rejects.toThrow(/two_people/);
    expect((await call(one, 'POST', 'privacy/requests', { code: one.code, kind: 'erase' })).status).toBe(409); // không tự ghi cho mình
  });
});

describe('Sổ sự cố dữ liệu cá nhân', () => {
  it('Đồng hồ 72 giờ, chưa đánh giá coi như phải báo, "không phải báo" cần lý do và người thứ hai, ghi biên nhận', async () => {
    const [one, two, plain] = [await person(a, 'privacy_officer'), await person(a, 'privacy_officer'), await person(a)];
    expect((await call(plain, 'GET', 'privacy/incidents')).status).toBe(403);
    const made = await call(one, 'POST', 'privacy/incidents', {
      description: 'Mất máy tính xách tay có bảng tính', dataKinds: ['identity', 'location'], affected: 40,
      detectedAt: new Date(Date.now() - 50 * 3_600_000).toISOString(),
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ state: 'open', mustReport: true, sensitive: true, reminder: 48, overdue: false });
    expect(made.body.hoursLeft).toBeGreaterThanOrEqual(21);
    const id = made.body.id as string;
    expect((await call(one, 'POST', `privacy/incidents/${id}/assess`, { version: 1, needsReport: false })).status).toBe(422); // thiếu lý do
    expect((await call(one, 'POST', `privacy/incidents/${id}/assess`, { version: 1, needsReport: false, reason: 'Máy đã mã hoá, không lộ dữ liệu' })).status).toBe(200);
    expect((await call(one, 'POST', `privacy/incidents/${id}/approve-no-report`, { version: 2 })).status).toBe(409); // cùng người
    expect((await call(two, 'POST', `privacy/incidents/${id}/approve-no-report`, { version: 1 })).status).toBe(409); // phiên bản cũ
    expect((await call(one, 'POST', `privacy/incidents/${id}/reported`, { version: 2, receipt: 'X' })).status).toBe(409); // đang chờ duyệt
    const closed = await call(two, 'POST', `privacy/incidents/${id}/approve-no-report`, { version: 2 });
    expect(closed.body).toMatchObject({ state: 'closed_no_report', mustReport: false });

    const other = (await call(one, 'POST', 'privacy/incidents', { description: 'Gửi nhầm danh sách', dataKinds: ['contact'] })).body.id as string;
    const must = await call(one, 'POST', `privacy/incidents/${other}/assess`, { version: 1, needsReport: true });
    expect(must.body.state).toBe('must_report');
    const reported = await call(one, 'POST', `privacy/incidents/${other}/reported`, { version: 2, receipt: 'BN-123' });
    expect(reported.body).toMatchObject({ state: 'reported', receiptNo: 'BN-123' });
    const detail = await call(one, 'GET', `privacy/incidents/${other}`);
    expect(detail.body.draft).toContain('Gửi nhầm danh sách');
    expect(detail.body.events.map((e: { event: string }) => e.event)).toEqual(['created', 'assessed', 'reported']);
    const [tenantB] = [await person(b, 'privacy_officer')];
    expect((await call(tenantB, 'GET', `privacy/incidents/${other}`)).status).toBe(404);
  });
});
