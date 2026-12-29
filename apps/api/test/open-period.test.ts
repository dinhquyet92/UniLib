import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DEFAULT_RULE, dueAt, OpenPeriods } from '../src/modules/repository/open-period.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Bộ đếm công khai toàn văn (docs/dac-ta/phap-ly-vn.md, mục 3.6 và 8). Thời điểm đưa vào tay nên không phải chờ.
const RULE = { months: 1, minDays: 30 };
/** Giờ Việt Nam. */
const at = (local: string) => new Date(`${local}:00+07:00`);

interface User { readonly token: string; readonly id: string; readonly code: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let collection: string;
let manager: User;
let keeper: User;
let cataloger: User;

const one = async (text: string, ...values: unknown[]): Promise<string> => (await admin.query(text, values)).rows[0].id;
async function makeUser(role: string | null): Promise<User> {
  const sub = randomUUID();
  const id = await one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $2) RETURNING id`, a.id, sub);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [a.id, id, role]);
  return { id, code: sub, token: await idp.accessToken(sub, `${role ? 'admin' : 'web'}-${a.slug}`) };
}
async function call(user: User, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const reply = await app.inject({ method, url: path, headers: { host: a.host, authorization: `Bearer ${user.token}` }, ...(body && { payload: body }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}

interface Thesis { readonly id: string; readonly instanceId: string; readonly objectId: string; readonly submitter: User }
async function thesis({ degree = 'doctor', notice = '2027-02-01' as string | null, level = 'open' } = {}): Promise<Thesis> {
  const submitter = await makeUser(null);
  const advisor = await makeUser(null);
  const targetId = await one(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES ($1, $2, $3, '{"vi":"Loại"}') RETURNING id`, a.id, collection, degree);
  const instanceId = await one(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'thesis', 'Luận án', 'public', now()) RETURNING id`, a.id);
  const id = await one(`INSERT INTO repository.submission (tenant_id, submitter_id, advisor_id, instance_id, collection_id, target_id, metadata, state, licence_agreed_at, submitted_at, published_at, access, admission_notice_on)
    VALUES ($1, $2, $3, $4, $5, $6, '{"title":"Luận án"}', 'published', now(), now(), now(), '{"settings":null}', $7) RETURNING id`, a.id, submitter.id, advisor.id, instanceId, collection, targetId, notice);
  return { id, instanceId, objectId: await file(instanceId, level), submitter };
}
async function file(instanceId: string, level: string): Promise<string> {
  const objectId = await one(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, a.id, instanceId);
  await admin.query(`INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
                     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', 1000, sha256('x'), 4, 'clean')`, [a.id, objectId, `${objectId}/x`]);
  const licence = await one(`INSERT INTO access.licence (tenant_id, name, basis, valid) VALUES ($1, 'Của A', 'author_grant', daterange('2020-01-01', NULL)) RETURNING id`, a.id);
  await admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) VALUES ($1, $2, $3, $4)`, [a.id, objectId, licence, level]);
  return objectId;
}
const setLevel = (objectId: string, level: string) => admin.query('UPDATE access.policy SET level = $2 WHERE digital_object_id = $1', [objectId, level]);
const tick = (when: Date) => app.get(TenantContext).run(a, () => app.get(OpenPeriods, { strict: false }).tick(when));
const periods = async (id: string) =>
  (await admin.query(`SELECT opened_at AS opened, closed_at AS closed, close_reason AS reason, met_at AS met FROM repository.open_period WHERE submission_id = $1 ORDER BY opened_at`, [id])).rows;
const events = async (id: string) => (await admin.query(`SELECT subject, data FROM platform.outbox WHERE tenant_id = $1 AND type = 'vn.edu.unilib.submission.public_period_met.v1' AND subject = $2`, [a.id, `submissions/${id}`])).rows;
const status = async (id: string) => (await call(manager, 'GET', `/v1/repository/submissions/${id}`)).body.period;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'dem');
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    a.id, { issuer: idp.issuer, web_client_id: `web-${a.slug}`, admin_client_id: `admin-${a.slug}`, code_claim: 'student_code' }]);
  collection = await one(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'la', '{"vi":"Luận án"}') RETURNING id`, a.id);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', OPENSEARCH_URL: '' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'thesis_compliance', true), ($1, 'notification', true)`, [a.id]);
  [manager, keeper, cataloger] = [await makeUser('repository_manager'), await makeUser('repository_restricted'), await makeUser('cataloger')];
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Mốc đủ thời gian', () => {
  it('Lấy mốc muộn hơn giữa một tháng và 30 ngày, theo giờ Việt Nam', () => {
    const due = (local: string, rule = RULE) => new Date(dueAt(at(local), rule).getTime() + 7 * 3_600_000).toISOString().slice(0, 16);
    expect(due('2027-01-31T10:00')).toBe('2027-03-02T10:00'); // một tháng là 28/02, chưa đủ 30 ngày
    expect(due('2028-01-31T10:00')).toBe('2028-03-01T10:00'); // năm nhuận
    expect(due('2027-02-01T00:30')).toBe('2027-03-03T00:30'); // tháng Hai có 28 ngày
    expect(due('2027-02-28T23:59')).toBe('2027-03-30T23:59');
    expect(due('2027-03-15T08:00')).toBe('2027-04-15T08:00'); // tháng 31 ngày: mốc tháng muộn hơn
    expect(due('2027-04-10T08:00')).toBe('2027-05-10T08:00');
    expect(due('2027-12-31T01:00')).toBe('2028-01-31T01:00');
    // 00:30 giờ Việt Nam vẫn là ngày hôm trước theo UTC: không được tính theo ngày UTC.
    expect(due('2027-03-01T00:30')).toBe('2027-04-01T00:30');
    expect(due('2027-01-31T10:00', { months: 1, minDays: 0 })).toBe('2027-02-28T10:00');
    expect(due('2027-01-31T10:00', { months: 0, minDays: 10 })).toBe('2027-02-10T10:00');
  });
});

describe('Bộ đếm', () => {
  it('Bắt đầu 31/01: tới 02/03 mới đủ; sự kiện và thư đúng một lần, chỉ có mã; sau đó đóng lại cũng không đổi kết luận', async () => {
    const t = await thesis();
    await tick(at('2027-01-31T10:00'));
    await tick(at('2027-02-28T10:00'));
    await tick(at('2027-03-02T09:50'));
    expect(await periods(t.id)).toMatchObject([{ opened: at('2027-01-31T10:00'), closed: null, met: null }]);
    expect(await events(t.id)).toEqual([]);
    await Promise.all([tick(at('2027-03-02T10:00')), tick(at('2027-03-02T10:00'))]); // hai worker cùng lúc
    await tick(at('2027-03-03T10:00'));
    expect(await events(t.id)).toEqual([{ subject: `submissions/${t.id}`, data: { submissionId: t.id, personCode: t.submitter.code } }]);
    const letters = (await admin.query(`SELECT template, data FROM notification.message WHERE person_id = $1`, [t.submitter.id])).rows;
    expect(letters).toEqual([{ template: 'submission.public_period_met', data: { submissionId: t.id } }]);
    await setLevel(t.objectId, 'closed');
    await tick(at('2027-04-01T10:00'));
    expect(await status(t.id)).toMatchObject({ status: 'met', metAt: at('2027-03-02T10:00').toISOString() });
    expect(await events(t.id)).toHaveLength(1);
    // Người nộp cũng thấy trạng thái này ở cổng bạn đọc.
    expect((await call(t.submitter, 'GET', `/v1/submissions/${t.id}`)).body.period).toMatchObject({ status: 'met' });
  });

  it('Gián đoạn một ngày thì đếm lại từ đầu, và giữ lịch sử', async () => {
    const t = await thesis();
    await tick(at('2027-04-01T08:00'));
    await setLevel(t.objectId, 'closed');
    await tick(at('2027-04-29T08:00'));
    await setLevel(t.objectId, 'open');
    await tick(at('2027-04-30T08:00'));
    await tick(at('2027-05-02T08:00')); // đủ tháng kể từ lần mở đầu, nhưng không tính nữa
    expect(await periods(t.id)).toMatchObject([
      { opened: at('2027-04-01T08:00'), closed: at('2027-04-29T08:00'), reason: 'not_public', met: null }, { opened: at('2027-04-30T08:00'), closed: null, met: null }]);
    expect(await events(t.id)).toEqual([]);
    expect(await status(t.id)).toMatchObject({ status: 'counting', openedAt: at('2027-04-30T08:00').toISOString(), dueAt: at('2027-05-30T08:00').toISOString(), interruptions: [{ reason: 'not_public' }] });
    await tick(at('2027-05-30T08:00'));
    expect(await events(t.id)).toHaveLength(1);
  });

  it('Chỉ mở cho thành viên trường, chỉ đọc tại thư viện, hay còn một tệp chưa mở: khách không đọc được nên chưa tính', async () => {
    for (const level of ['authenticated', 'read_online', 'closed']) {
      const t = await thesis({ level });
      await tick(at('2027-06-01T08:00'));
      expect(await periods(t.id), level).toEqual([]);
      expect(await status(t.id), level).toMatchObject({ status: 'not_counted', reason: 'guest_blocked' });
    }
    const onsite = await thesis();
    await admin.query('UPDATE access.policy SET onsite_only = true WHERE digital_object_id = $1', [onsite.objectId]);
    const embargoed = await thesis();
    await admin.query(`UPDATE access.policy SET embargo_until = '2027-06-02' WHERE digital_object_id = $1`, [embargoed.objectId]);
    const partial = await thesis();
    const appendix = await file(partial.instanceId, 'authenticated');
    await tick(at('2027-06-01T08:00'));
    for (const t of [onsite, embargoed, partial]) expect(await periods(t.id)).toEqual([]);
    await setLevel(appendix, 'open');
    await tick(at('2027-06-02T00:10')); // embargo hết theo ngày Việt Nam
    for (const t of [embargoed, partial]) expect(await periods(t.id)).toHaveLength(1);
    expect(await periods(onsite.id)).toEqual([]);
  });

  it('Biểu ghi bị rút khỏi công khai thì dừng đếm', async () => {
    const t = await thesis();
    await tick(at('2027-06-05T08:00'));
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = $1`, [t.instanceId]);
    await tick(at('2027-06-06T08:00'));
    expect(await periods(t.id)).toMatchObject([{ reason: 'not_public' }]);
  });

  it('Đặt hạn chế công bố thì khoảng đang đếm đóng ngay, không chờ lượt sau', async () => {
    const t = await thesis();
    await tick(new Date(Date.now() - 86_400_000));
    const set = await call(keeper, 'POST', '/v1/repository/restrictions/new', { instanceId: t.instanceId, kind: 'fulltext', basis: 'x', documentRef: 'QĐ', reviewOn: '2199-01-01' });
    expect(set.status).toBe(200);
    expect(await periods(t.id)).toMatchObject([{ reason: 'restricted', closed: expect.any(Date), met: null }]);
    expect(await status(t.id)).toMatchObject({ status: 'not_counted', reason: 'restricted' });
  });

  it('Khoá thông báo trước 01/01/2027, thạc sĩ: không áp dụng; thiếu ngày thông báo: hỏi, không đoán', async () => {
    const old = await thesis({ notice: '2026-12-31' });
    const edge = await thesis({ notice: '2027-01-01' });
    const master = await thesis({ degree: 'master' });
    const unknown = await thesis({ notice: null });
    await tick(at('2027-07-01T08:00'));
    expect(await status(old.id)).toMatchObject({ status: 'not_applicable', reason: 'before_rule', rule: null });
    expect(await status(master.id)).toMatchObject({ status: 'not_applicable', reason: 'degree' });
    expect(await status(unknown.id)).toMatchObject({ status: 'not_counted', reason: 'missing_notice' });
    expect(await status(edge.id)).toMatchObject({ status: 'counting', rule: { effectiveFrom: DEFAULT_RULE.effectiveFrom, months: 1, minDays: 30, verified: false } });
    for (const t of [old, master, unknown]) expect(await periods(t.id)).toEqual([]);

    const { version } = (await call(manager, 'GET', `/v1/repository/submissions/${unknown.id}`)).body;
    const url = `/v1/repository/submissions/${unknown.id}/admission-notice`;
    expect((await call(manager, 'PUT', url, { admissionNoticeOn: '2027-02-30', version })).body.fields).toHaveProperty('admissionNoticeOn');
    expect((await call(manager, 'PUT', url, { admissionNoticeOn: '2027-02-01', version: version + 1 })).status).toBe(409);
    expect((await call(cataloger, 'PUT', url, { admissionNoticeOn: '2027-02-01', version })).status).toBe(403);
    expect((await call(manager, 'PUT', url, { admissionNoticeOn: '2027-02-01', version })).body.period).toMatchObject({ status: 'not_counted', reason: 'waiting' });
    // Sửa ngày làm quy tắc không còn áp dụng: khoảng đang đếm đóng lại.
    await tick(at('2027-07-02T08:00'));
    expect((await call(manager, 'PUT', url, { admissionNoticeOn: '2026-02-01', version: version + 1 })).status).toBe(200);
    await tick(at('2027-07-03T08:00'));
    expect(await periods(unknown.id)).toMatchObject([{ reason: 'out_of_scope' }]);
  });
});

describe('Quy tắc của trường', () => {
  it('Dòng nạp sẵn ghi rõ chưa xác minh, sửa được, sửa rồi không bị nạp lại; tắt tính năng thì không đếm', async () => {
    const url = '/v1/repository/publication-rules';
    const { rules } = (await call(manager, 'GET', url)).body;
    expect(rules).toMatchObject([{ degree: 'doctor', effectiveFrom: '2027-01-01', months: 1, minDays: 30, verified: false, enabled: true }]);
    expect(rules[0].basis).toMatch(/chưa xác minh/);
    const edited = { ...rules[0], effectiveFrom: '2027-03-01', months: 2, verified: true, basis: 'Đã đối chiếu' };
    expect((await call(manager, 'PUT', `${url}/${rules[0].id}`, { ...edited, months: 0, minDays: 0 })).body.fields).toHaveProperty('minDays');
    expect((await call(manager, 'PUT', `${url}/${rules[0].id}`, edited)).body.rules).toMatchObject([{ effectiveFrom: '2027-03-01', months: 2, verified: true, version: 2 }]);
    expect((await call(manager, 'PUT', `${url}/${rules[0].id}`, edited)).status).toBe(409); // phiên bản cũ
    expect((await call(manager, 'GET', url)).body.rules).toHaveLength(1);
    const master = { degree: 'master', effectiveFrom: '2027-01-01', months: 0, minDays: 10, basis: 'Quy định của trường', verified: true, enabled: true };
    expect((await call(manager, 'POST', `${url}/new`, master)).body.rules).toHaveLength(2);
    expect((await call(manager, 'POST', `${url}/new`, master)).body.fields).toHaveProperty('effectiveFrom');
    expect((await call(cataloger, 'GET', url)).status).toBe(403);

    const t = await thesis({ degree: 'master' });
    await tick(at('2027-08-01T08:00'));
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'thesis_compliance'`, [a.id]);
    expect(await tick(at('2027-08-12T08:00'))).toBe(0);
    expect((await call(manager, 'GET', url)).status).toBe(404);
    expect(await status(t.id)).toBeNull();
    await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'thesis_compliance'`, [a.id]);
    await tick(at('2027-08-12T08:00'));
    expect(await events(t.id)).toHaveLength(1);
  });
});
