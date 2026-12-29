import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { SimilarityGate, type SimilarityProvider } from '../src/modules/repository/similarity.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { makePdf } from './pdf.mjs';
import { ensurePages } from './pages.js';
import { createSchool, type School } from './schools.js';

// Duyệt theo khoa, kết quả trùng lặp và căn cứ ngoại lệ bản quyền (docs/dac-ta/phap-ly-vn.md, mục 3.6 và 3.10).
// PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-dk-'));
const pdf = makePdf({ pages: 2 });
const METADATA = {
  title: 'Mô hình dòng chảy trong kênh hở', subtitle: null, language: 'vi', year: 2026,
  abstract: { vi: 'Tóm tắt của luận án.', en: null }, keywords: ['Thuỷ lực'], program: 'Cơ học', orgUnit: 'CO-HOC',
};
const LOAN = { level: 'controlled_loan', basis: 'statutory_exception', licenceName: 'Liên thông thư viện', validFrom: '2020-01-01', concurrentLimit: 2 };

interface User { readonly token: string; readonly id: string; readonly email: string; readonly code: string }
interface View { readonly id: string; readonly version: number; readonly state: string; readonly instanceId: string; readonly files: { objectId: string }[] }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let target: string;
let student: User;
let advisor: User;
let faculty: User; // người duyệt của khoa CO-HOC
let facultyWeb: string; // cùng người đó, phiên của cổng bạn đọc
let otherFaculty: User; // người duyệt của khoa VAT-LY
let manager: User;
let keeper: User; // chỉ có vai trò tài liệu hạn chế
let officer: User;
let officer2: User;
let cataloger: User;

async function makeUser(client: 'admin' | 'web', { roles = [], kind }: { roles?: readonly string[]; kind?: string } = {}): Promise<User> {
  const sub = randomUUID();
  const email = `${sub.slice(0, 8)}@${a.slug}.example`;
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, email) VALUES ($1, $2, $2, $3, $4) RETURNING id`, [a.id, sub, `Người ${sub.slice(0, 4)}`, email]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [a.id, rows[0].id, role]);
  if (kind) await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, daterange('2020-01-01', NULL))`, [a.id, rows[0].id, kind]);
  return { token: await idp.accessToken(sub, `${client}-${a.slug}`), id: rows[0].id, email, code: sub };
}
async function call(user: User | string | null, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const token = typeof user === 'string' ? user : user?.token;
  const reply = await app.inject({
    method, url: path,
    headers: { host: a.host, ...(token && { authorization: `Bearer ${token}` }), ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
async function ok(...args: Parameters<typeof call>) {
  const reply = await call(...args);
  expect([200, 201], `${args[1]} ${args[2]}: ${reply.text}`).toContain(reply.status);
  return reply.body;
}
const rowsOf = async (text: string, ...values: unknown[]) => (await admin.query(text, values)).rows;
const setUnitReview = (on: boolean) => admin.query('UPDATE repository.submission_target SET unit_review = $2 WHERE id = $1', [target, on]);

async function draft(metadata: object = METADATA): Promise<View> {
  const created = await ok(student, 'POST', '/v1/submissions', { targetId: target, stateSecret: false });
  await ok(student, 'PUT', `/v1/submissions/${created.id}`, { metadata, advisorEmail: advisor.email, version: created.version });
  const begun = await ok(student, 'POST', `/v1/submissions/${created.id}/uploads`, { fileName: 'luan-an.pdf', size: pdf.length });
  await ok(student, 'PUT', `/v1/submissions/uploads/${begun.id}/parts/1`, pdf);
  await ok(student, 'POST', `/v1/submissions/uploads/${begun.id}/finish`);
  await app.get(TenantContext).run(a, () => app.get(Ingestion, { strict: false }).next(new AbortController().signal, begun.id));
  return ok(student, 'GET', `/v1/submissions/${created.id}`);
}
const submit = (view: View) => call(student, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version });
async function advised(): Promise<View> {
  const sent = await submit(await draft());
  expect(sent.status, sent.text).toBe(200);
  return ok(advisor, 'POST', `/v1/submissions/${sent.body.id}/advisor`, { decision: 'approve', version: sent.body.version });
}
const unitDecision = (user: User | string, view: View, body: object) => call(user, 'POST', `/v1/unit-reviews/${view.id}/decision`, { version: view.version, ...body });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'dk');
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    a.id, { issuer: idp.issuer, web_client_id: `web-${a.slug}`, admin_client_id: `admin-${a.slug}`, code_claim: 'student_code' }]);
  await provisionTenant(a.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  await admin.query(`UPDATE tenancy.tenant SET handle_prefix = '20.500.44444' WHERE id = $1`, [a.id]);
  await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${a.host}`, a.id]);
  await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name, position) VALUES ($1, 'CO-HOC', '{"vi":"Khoa Cơ học"}', 1), ($1, 'VAT-LY', '{"vi":"Khoa Vật lý"}', 2), ($1, 'TRONG', '{"vi":"Khoa chưa có người duyệt"}', 3)`, [a.id]);
  const [collection] = await rowsOf(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'ts', '{"vi":"Luận án"}') RETURNING id`, a.id);
  [{ id: target }] = await rowsOf(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label, unit_review) VALUES ($1, $2, 'doctor', '{"vi":"Luận án tiến sĩ"}', true) RETURNING id`, a.id, collection.id) as [{ id: string }];
  for (const key of ['thesis_compliance', 'notification']) await admin.query('INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, $2, true)', [a.id, key]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), S3_ENDPOINT: S3, SECRETS_DIR: secretsDir });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [student, advisor, faculty, otherFaculty, manager, keeper, officer, officer2, cataloger] = await Promise.all([
    makeUser('web', { kind: 'postgraduate' }), makeUser('web', { kind: 'lecturer' }), makeUser('admin', { kind: 'lecturer' }), makeUser('admin', { kind: 'staff' }),
    makeUser('admin', { roles: ['repository_manager'] }), makeUser('admin', { roles: ['repository_restricted'] }),
    makeUser('admin', { roles: ['copyright_officer'] }), makeUser('admin', { roles: ['copyright_officer'] }), makeUser('admin', { roles: ['cataloger'] }),
  ]) as [User, User, User, User, User, User, User, User, User];
  facultyWeb = await idp.accessToken(faculty.code, `web-${a.slug}`);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
});

describe('Khai người duyệt theo khoa', () => {
  it('Chỉ nhận giảng viên hay cán bộ đang công tác; khai trùng và khoa lạ bị từ chối', async () => {
    const add = (unitCode: string, person: string) => call(manager, 'POST', '/v1/repository/unit-reviewers/new', { unitCode, person });
    expect((await add('CO-HOC', student.email)).body.fields).toHaveProperty('person');
    expect((await add('KHONG-CO', faculty.email)).body.fields).toHaveProperty('unitCode');
    expect((await call(cataloger, 'GET', '/v1/repository/unit-reviewers')).status).toBe(403);

    expect((await call(faculty, 'GET', '/v1/unit-reviews/units')).body).toEqual([]);
    const listed = await add('CO-HOC', faculty.email.toUpperCase());
    expect(listed.status, listed.text).toBe(200);
    expect(listed.body.required).toBe(true);
    expect((await add('CO-HOC', faculty.code)).body.fields).toHaveProperty('person');
    expect((await add('VAT-LY', otherFaculty.code)).status).toBe(200);
    expect((await call(faculty, 'GET', '/v1/unit-reviews/units')).body).toEqual([{ code: 'CO-HOC', name: 'Khoa Cơ học' }]);
    // Phiên của cổng bạn đọc chưa qua bước xác thực thứ hai: coi như không phải người duyệt.
    expect((await call(facultyWeb, 'GET', '/v1/unit-reviews/units')).body).toEqual([]);
  });

  it('Màn hình loại nhận nộp bật tắt được việc qua khoa; không gửi thì giữ nguyên', async () => {
    const [{ collection_id: collectionId }] = await rowsOf('SELECT collection_id FROM repository.submission_target WHERE id = $1', target) as [{ collection_id: string }];
    const put = async (extra: object) => (await ok(manager, 'PUT', `/v1/repository/submission-targets/${target}`, { label: 'Luận án tiến sĩ', degree: 'doctor', collectionId, open: true, ...extra })).targets[0].unitReview;
    expect(await put({ unitReview: false })).toBe(false);
    expect(await put({ unitReview: true })).toBe(true);
    expect(await put({})).toBe(true);
  });
});

describe('Luồng ba bước duyệt', () => {
  it('Khoa trống, khoa lạ hay khoa chưa có người duyệt thì chặn ngay lúc nộp', async () => {
    const view = await draft({ ...METADATA, orgUnit: null });
    expect((view as never as { units: { code: string }[] }).units.map(({ code }) => code)).toEqual(['CO-HOC', 'VAT-LY']);
    let version = view.version;
    for (const orgUnit of [null, 'Khoa Cơ học', 'TRONG']) {
      version = (await ok(student, 'PUT', `/v1/submissions/${view.id}`, { metadata: { ...METADATA, orgUnit }, advisorEmail: advisor.email, version })).version;
      const sent = await submit({ ...view, version });
      expect(sent.status).toBe(422);
      expect(Object.keys(sent.body.fields)).toEqual(['orgUnit']);
    }
    expect((await call(student, 'GET', `/v1/submissions/${view.id}`)).body.state).toBe('draft');
  });

  it('Giảng viên, khoa, thư viện lần lượt duyệt; khoa khác và phiên cổng bạn đọc nhận 404', async () => {
    const view = await advised();
    expect(view.state).toBe('unit_review');
    // Đúng người được báo, và thư không mang nhan đề.
    const mail = await rowsOf(`SELECT person_id, data FROM notification.message WHERE ref = $1`, `unit-reviews/${view.id}`);
    expect(mail).toEqual([{ person_id: faculty.id, data: {} }]);
    const events = await rowsOf(`SELECT data->>'state' AS state FROM platform.outbox WHERE subject = $1 AND type LIKE '%state_changed%' ORDER BY id`, `submissions/${view.id}`);
    expect(events.map(({ state }) => state)).toEqual(['advisor_review', 'unit_review']);

    // Thư viện chưa quyết được, và cũng thấy bản này đang chờ ai.
    const library = await ok(manager, 'GET', `/v1/repository/submissions/${view.id}`);
    expect(library).toMatchObject({ state: 'unit_review', unit: { code: 'CO-HOC', reviewers: [expect.any(String)] }, can: { decide: false } });
    expect((await call(manager, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'changes', note: 'Sửa', version: view.version })).status).toBe(409);
    expect((await call(manager, 'GET', '/v1/repository/submissions?state=unit_review')).body.map(({ id }: View) => id)).toContain(view.id);

    for (const user of [otherFaculty, manager, keeper, facultyWeb, student]) {
      expect((await call(user, 'GET', `/v1/unit-reviews/${view.id}`)).status).toBe(404);
      expect((await unitDecision(user, view, { decision: 'approve' })).status).toBe(404);
      expect((await call(user, 'POST', `/v1/unit-reviews/${view.id}/preview`)).status).toBe(404);
      expect((await call(user, 'GET', '/v1/unit-reviews')).body.waiting).toEqual([]);
    }
    const queue = (await call(faculty, 'GET', '/v1/unit-reviews')).body;
    expect(queue.waiting.map(({ id }: View) => id)).toEqual([view.id]);
    const seen = await ok(faculty, 'GET', `/v1/unit-reviews/${view.id}`);
    expect(seen).toMatchObject({ viewer: 'unit', access: null, period: null, can: { decideUnit: true, decide: false, recordSimilarity: false } });

    expect((await unitDecision(faculty, view, { decision: 'reject', note: 'Không' })).status).toBe(422);
    expect((await unitDecision(faculty, view, { decision: 'changes' })).body.fields).toHaveProperty('note');
    expect((await unitDecision(faculty, { ...view, version: 1 }, { decision: 'approve' })).status).toBe(409);
    const passed = await unitDecision(faculty, view, { decision: 'approve' });
    expect(passed.body).toMatchObject({ state: 'library_review', can: { decideUnit: false } });
    expect(await rowsOf(`SELECT 1 FROM notification.message WHERE ref = $1`, `unit-reviews/${view.id}`)).toEqual([]);
    expect((await unitDecision(faculty, passed.body, { decision: 'approve' })).status).toBe(409);
    const approved = await call(manager, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: { level: 'closed' }, version: passed.body.version });
    expect(approved.body.state).toBe('approved');
  });

  it('Trả lại: người nộp sửa rồi nộp lại, đi lại từ đầu; tắt cờ giữa chừng không bỏ qua khoa của bản đang duyệt', async () => {
    const view = await advised();
    const back = await unitDecision(faculty, view, { decision: 'changes', note: 'Bổ sung chương 2' });
    expect(back.body.state).toBe('changes_requested');
    const mine = await ok(student, 'GET', `/v1/submissions/${view.id}`);
    expect(mine.events[0]).toMatchObject({ from: 'unit_review', to: 'changes_requested', note: 'Bổ sung chương 2' });
    const again = await submit(mine);
    expect(again.body.state).toBe('advisor_review');
    try {
      await setUnitReview(false);
      expect((await ok(advisor, 'POST', `/v1/submissions/${view.id}/advisor`, { decision: 'approve', version: again.body.version })).state).toBe('unit_review');
      // Bản nộp mới khi cờ tắt thì đi thẳng tới thư viện, khoa trống cũng nộp được.
      const plain = await submit(await draft({ ...METADATA, orgUnit: null }));
      expect(plain.status, plain.text).toBe(200);
      expect((await ok(advisor, 'POST', `/v1/submissions/${plain.body.id}/advisor`, { decision: 'approve', version: plain.body.version })).state).toBe('library_review');
      expect((await call(faculty, 'GET', `/v1/unit-reviews/${plain.body.id}`)).status).toBe(404);
    } finally {
      await setUnitReview(true);
    }
  });

  it('Đọc thử: bấm "Đọc thử" mới đọc được, chỉ khi còn chờ khoa và còn là người duyệt', async () => {
    const view = await advised();
    const read = async () => (await call(facultyWeb, 'POST', '/v1/read-sessions', { objectId: view.files[0]!.objectId })).body?.allow;
    await ensurePages(admin, view.files[0]!.objectId);
    expect(await read()).not.toBe(true);
    const opened = await ok(faculty, 'POST', `/v1/unit-reviews/${view.id}/preview`);
    expect(Object.keys(opened.urls)).toEqual([view.files[0]!.objectId]);
    expect(await read()).toBe(true);
    await unitDecision(faculty, view, { decision: 'approve' });
    expect(await read()).not.toBe(true);
  });

  it('Không bỏ được người duyệt cuối cùng khi khoa còn bản nộp đang duyệt', async () => {
    const view = await advised();
    const reviewers = async () => (await ok(manager, 'GET', '/v1/repository/unit-reviewers')).units.find(({ code }: { code: string }) => code === 'CO-HOC');
    const [only] = (await reviewers()).reviewers;
    expect((await call(manager, 'POST', `/v1/repository/unit-reviewers/${only.id}/remove`)).status).toBe(409);
    const spare = await makeUser('admin', { kind: 'lecturer' });
    await ok(manager, 'POST', '/v1/repository/unit-reviewers/new', { unitCode: 'CO-HOC', person: spare.email });
    await ok(manager, 'POST', `/v1/repository/unit-reviewers/${only.id}/remove`);
    expect((await call(faculty, 'GET', `/v1/unit-reviews/${view.id}`)).status).toBe(404);
    expect((await unitDecision(spare, view, { decision: 'approve' })).body.state).toBe('library_review');
    await ok(manager, 'POST', '/v1/repository/unit-reviewers/new', { unitCode: 'CO-HOC', person: faculty.email });
  });

  it('Đề tài đề nghị ẩn: người duyệt của khoa không thấy nhan đề, người giữ vai trò tài liệu hạn chế duyệt thay', async () => {
    const view = await advised();
    await ok(student, 'POST', `/v1/submissions/${view.id}/restriction`, { kind: 'hidden', basis: 'Có thoả thuận bảo mật' });
    const waiting = (user: User) => call(user, 'GET', '/v1/unit-reviews').then(({ body }) => body.waiting.find(({ id }: View) => id === view.id));
    expect(await waiting(faculty)).toMatchObject({ title: 'Đề tài hạn chế', restricted: true });
    for (const reply of [await call(faculty, 'GET', `/v1/unit-reviews/${view.id}`), await unitDecision(faculty, view, { decision: 'approve' })]) {
      expect(reply.status).toBe(403);
      expect(reply.text).not.toContain('dòng chảy');
    }
    expect(await waiting(keeper)).toMatchObject({ title: METADATA.title });
    expect((await unitDecision(keeper, view, { decision: 'approve' })).body.state).toBe('library_review');
  });
});

describe('Kết quả kiểm trùng lặp', () => {
  const RESULT = { tool: 'Công cụ của trường', reportRef: 'BC-12', percent: 97.456, conclusion: 'Trùng phần trích dẫn, đã xem từng đoạn.', checkedOn: '2026-01-15' };
  const record = (view: View, body: object = RESULT) => call(manager, 'POST', `/v1/repository/submissions/${view.id}/similarity`, body);

  it('Tỷ lệ cao không đổi trạng thái, không chặn duyệt; chỉ khoa và thư viện thấy', async () => {
    const view = await advised();
    expect(Object.keys((await record(view, { percent: 101 })).body.fields).sort()).toEqual(['checkedOn', 'conclusion', 'percent', 'tool']);
    const saved = await record(view);
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body).toMatchObject({ state: 'unit_review', version: view.version, similarity: [{ percent: 97.46, provider: 'manual', outdated: false }] });
    expect((await ok(faculty, 'GET', `/v1/unit-reviews/${view.id}`)).similarity).toHaveLength(1);
    expect((await ok(student, 'GET', `/v1/submissions/${view.id}`)).similarity).toBeNull();
    expect((await ok(advisor, 'GET', `/v1/submissions/${view.id}`)).similarity).toBeNull();
    expect((await call(faculty, 'POST', `/v1/repository/submissions/${view.id}/similarity`, RESULT)).status).toBe(403);
    expect((await unitDecision(faculty, view, { decision: 'approve' })).body.state).toBe('library_review');
  });

  it('Đề tài hạn chế hay đang đề nghị hạn chế: không nhận kết quả, và nhà cung cấp không bao giờ được gọi', async () => {
    const view = await advised();
    const sent: string[] = [];
    const spy: SimilarityProvider = { key: 'gia', submit: async ({ submissionId }) => (sent.push(submissionId), 'ma-1'), fetch: async () => null };
    const gate = new SimilarityGate(spy);
    const through = () => app.get(TenantContext).run(a, () => app.get(Database).transaction((tx) => gate.submit(tx, view)));
    // Đối chứng: chưa có hạn chế thì cổng cho qua, và chỉ mang theo mã.
    expect(await through()).toBe('ma-1');
    expect(sent).toEqual([view.id]);
    await ok(student, 'POST', `/v1/submissions/${view.id}/restriction`, { kind: 'fulltext', basis: 'Chờ đăng ký sáng chế' });
    await expect(through()).rejects.toMatchObject({ status: 409 });
    const refused = await record(view);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('restricted');
    expect((await ok(manager, 'GET', `/v1/repository/submissions/${view.id}`)).can.recordSimilarity).toBe(false);
    await ok(advisor, 'POST', `/v1/submissions/${view.id}/restriction/confirm`, { decision: 'confirm' });
    await expect(through()).rejects.toMatchObject({ status: 409 });
    await ok(keeper, 'POST', '/v1/repository/restrictions/new', { instanceId: view.instanceId, kind: 'fulltext', basis: 'Thoả thuận', documentRef: 'QĐ-02', reviewOn: '2199-01-01' });
    await expect(through()).rejects.toMatchObject({ status: 409 });
    expect(sent).toHaveLength(1);
  });
});

describe('Căn cứ ngoại lệ bản quyền', () => {
  const CHECK = { kind: 'library_network', checkedOn: '2026-01-10', evidence: 'Tra ba nhà phát hành, không có bản số.', copies: 2, confirmed: true };
  async function document(): Promise<{ instanceId: string; objectId: string }> {
    const [record] = await rowsOf(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', 'Sách đã hết bản in', 'public', now()) RETURNING id`, a.id);
    const [object] = await rowsOf(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Bản quét') RETURNING id`, a.id, record.id);
    return { instanceId: record.id, objectId: object.id };
  }
  const setPolicy = async (objectId: string, settings: object) => {
    const [row] = await rowsOf('SELECT version FROM access.policy WHERE digital_object_id = $1', objectId);
    return call(cataloger, 'PUT', `/v1/cataloging/digital-objects/${objectId}/policy`, { label: 'Bản quét', version: row?.version ?? 0, policy: settings });
  };
  const propose = (objectId: string, change: object = {}) => call(cataloger, 'POST', '/v1/access/exceptions/new', { ...CHECK, objectId, ...change });
  const levelOf = async (objectId: string) => (await rowsOf('SELECT level FROM access.policy WHERE digital_object_id = $1', objectId))[0]?.level;

  it('Loại chưa được pháp chế duyệt thì không khai được; chỉ người phụ trách bản quyền ghi việc duyệt loại', async () => {
    const { objectId, instanceId } = await document();
    expect((await call(cataloger, 'GET', `/v1/access/exceptions/records/${instanceId}`)).body.documents).toEqual([{ objectId, label: 'Bản quét' }]);
    expect((await propose(objectId)).body.fields).toHaveProperty('kind');
    expect((await call(cataloger, 'PUT', '/v1/access/exceptions/kinds/library_network', { documentRef: 'TTr-1', active: true })).status).toBe(403);
    expect((await call(officer, 'PUT', '/v1/access/exceptions/kinds/khac', { documentRef: 'TTr-1', active: true })).status).toBe(404);
    for (const kind of ['library_network', 'preservation']) await ok(officer, 'PUT', `/v1/access/exceptions/kinds/${kind}`, { documentRef: 'TTr-1', active: true });
    expect(Object.keys((await propose(objectId, { evidence: '', checkedOn: '2199-01-01', copies: 0, confirmed: false })).body.fields).sort())
      .toEqual(['checkedOn', 'confirmed', 'copies', 'evidence']);
    expect((await propose(objectId, { kind: 'preservation' })).body.fields).toHaveProperty('copies');
  });

  it('Thiếu căn cứ thì không mở được; đủ căn cứ thì chỉ mở theo số bản; thu hồi thì đóng ngay', async () => {
    const { objectId } = await document();
    expect((await setPolicy(objectId, LOAN)).body.code).toBe('exception');
    expect((await setPolicy(objectId, { ...LOAN, level: 'authenticated', concurrentLimit: null })).body.fields).toHaveProperty('level');
    // CSDL tự chặn cả khi không đi qua API.
    await expect(admin.query(`
      WITH l AS (INSERT INTO access.licence (tenant_id, basis, name, valid, concurrent_limit) VALUES ($1, 'statutory_exception', 'Vòng qua API', daterange('2020-01-01', NULL), 1) RETURNING id)
      INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) SELECT $1, $2, id, 'controlled_loan' FROM l`, [a.id, objectId])).rejects.toThrow();

    const pending = await propose(objectId);
    expect(pending.status, pending.text).toBe(200);
    const [row] = pending.body.exceptions.filter((e: { objectId: string }) => e.objectId === objectId);
    expect((await propose(objectId)).status).toBe(409);
    expect((await setPolicy(objectId, LOAN)).status).toBe(409);
    expect((await call(cataloger, 'POST', `/v1/access/exceptions/${row.id}/decision`, { decision: 'approve', version: row.version })).status).toBe(403);
    await ok(officer, 'POST', `/v1/access/exceptions/${row.id}/decision`, { decision: 'approve', version: row.version });
    expect(await levelOf(objectId)).toBeUndefined();

    expect((await setPolicy(objectId, { ...LOAN, concurrentLimit: 3 })).body.code).toBe('exception');
    const opened = await setPolicy(objectId, LOAN);
    expect(opened.status, opened.text).toBe(200);
    expect((await setPolicy(objectId, { ...LOAN, concurrentLimit: 3 })).body.code).toBe('exception');
    expect((await setPolicy(objectId, { ...LOAN, concurrentLimit: 1 })).status).toBe(200);

    const revoked = await ok(officer, 'POST', `/v1/access/exceptions/${row.id}/revoke`, { reason: 'Đã có bản số trên thị trường', version: row.version + 1 });
    expect(revoked.exceptions.some((e: { objectId: string }) => e.objectId === objectId)).toBe(false);
    expect(await levelOf(objectId)).toBe('closed');
    expect((await setPolicy(objectId, LOAN)).body.code).toBe('exception');
  });

  it('Đổi từ căn cứ khác đang mở sang ngoại lệ cũng phải có căn cứ, và đổi được khi đã đủ', async () => {
    const { objectId } = await document();
    await expect(setPolicy(objectId, { level: 'open', basis: 'public_domain', licenceName: 'Hết hạn bảo hộ', validFrom: '2020-01-01' })).resolves.toMatchObject({ status: 200 });
    expect((await setPolicy(objectId, LOAN)).body.code).toBe('exception');
    expect(await levelOf(objectId)).toBe('open');
    const list = await propose(objectId);
    const [row] = list.body.exceptions.filter((e: { objectId: string }) => e.objectId === objectId);
    await ok(officer, 'POST', `/v1/access/exceptions/${row.id}/decision`, { decision: 'approve', version: row.version });
    const changed = await setPolicy(objectId, LOAN);
    expect(changed.status, changed.text).toBe(200);
    expect(await levelOf(objectId)).toBe('controlled_loan');
  });

  it('Người tra thị trường không tự duyệt; ba loại còn lại không mở đọc trực tuyến', async () => {
    const { objectId } = await document();
    const list = await ok(officer, 'POST', '/v1/access/exceptions/new', { ...CHECK, objectId, kind: 'preservation', copies: null });
    const [row] = list.exceptions.filter((e: { objectId: string }) => e.objectId === objectId);
    expect(row.can.decide).toBe(false);
    expect((await call(officer, 'POST', `/v1/access/exceptions/${row.id}/decision`, { decision: 'approve', version: row.version })).body.code).toBe('two_people');
    await ok(officer2, 'POST', `/v1/access/exceptions/${row.id}/decision`, { decision: 'approve', version: row.version });
    expect((await setPolicy(objectId, { ...LOAN, concurrentLimit: 1 })).body.code).toBe('exception');
  });

  it('Tài liệu mở từ trước mà thiếu căn cứ: nằm trong danh sách rà lại, vẫn mở, đóng được bất cứ lúc nào', async () => {
    const { objectId } = await document();
    const client = await admin.connect();
    try {
      // Dựng lại dòng có từ trước đợt này: tắt trigger trong đúng một giao dịch.
      await client.query(`BEGIN; SET LOCAL session_replication_role = replica`);
      await client.query(`
        WITH l AS (INSERT INTO access.licence (tenant_id, basis, name, valid) VALUES ($1, 'statutory_exception', 'Khai từ trước', daterange('2020-01-01', NULL)) RETURNING id)
        INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) SELECT $1, $2, id, 'authenticated' FROM l`, [a.id, objectId]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const review = await ok(cataloger, 'GET', '/v1/access/exceptions?tab=review');
    expect(review.review).toEqual([expect.objectContaining({ objectId, level: 'authenticated', licenceName: 'Khai từ trước' })]);
    expect(review.counts.review).toBe(1);
    expect(await levelOf(objectId)).toBe('authenticated');
    const closed = await setPolicy(objectId, { level: 'closed' });
    expect(closed.status, closed.text).toBe(200);
    expect((await ok(cataloger, 'GET', '/v1/access/exceptions?tab=review')).review).toEqual([]);
  });

  it('Tải tệp mới kèm quyền mở theo ngoại lệ thì báo ngay, và thư viện không duyệt luận văn bằng căn cứ này', async () => {
    const { instanceId } = await document();
    const upload = await call(cataloger, 'POST', `/v1/cataloging/records/${instanceId}/uploads`, { fileName: 'a.pdf', size: pdf.length, label: 'Bản quét', policy: LOAN });
    expect(upload.status, upload.text).toBe(422);
    const view = await advised();
    const passed = (await unitDecision(faculty, view, { decision: 'approve' })).body;
    const approved = await call(manager, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: LOAN, version: passed.version });
    expect(approved.status, approved.text).toBe(409);
    expect(approved.body.code).toBe('exception');
  });
});
