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
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { makePdf } from './pdf.mjs';
import { ensurePages } from './pages.js';
import { createSchool, type School } from './schools.js';

// Nộp và duyệt luận văn (docs/13). PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-nop-'));
const pdf = makePdf({ pages: 2 });
const READ = { level: 'authenticated', basis: 'author_grant', licenceName: 'Thoả thuận nộp luận văn', validFrom: '2020-01-01' };

interface User { readonly school: School; readonly token: string; readonly id: string; readonly email: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let target: string;
let targetB: string;
let collection: string;
let student: User;
let classmate: User;
let advisor: User;
let otherLecturer: User;
let librarian: User;
let cataloger: User;
let foreigner: User;

async function makeUser(school: School, client: 'admin' | 'web', options: { role?: string; kind?: string; orgUnit?: string } = {}): Promise<User> {
  const sub = randomUUID();
  const email = `${sub.slice(0, 8)}@${school.slug}.example`;
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, email) VALUES ($1, $2, $2, $3, $4) RETURNING id`,
    [school.id, sub, `Người ${sub.slice(0, 4)}`, email]);
  if (options.role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, options.role]);
  if (options.kind) {
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, org_unit, valid) VALUES ($1, $2, $3, $4, daterange('2020-01-01', NULL))`,
      [school.id, rows[0].id, options.kind, options.orgUnit ?? null]);
  }
  return { school, token: await idp.accessToken(sub, `${client}-${school.slug}`), id: rows[0].id, email };
}
async function call(user: User | School, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const [school, token] = 'token' in user ? [user.school, user.token] : [user, null];
  const reply = await app.inject({
    method, url: path,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }), ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const work = (school: School, only: string) => inSchool(school, () => app.get(Ingestion, { strict: false }).next(new AbortController().signal, only));

const METADATA = {
  title: 'Nhận dạng chữ viết tay tiếng Việt', subtitle: null, language: 'vi', year: 2026,
  abstract: { vi: 'Luận văn nghiên cứu nhận dạng chữ viết tay.\n\nKết quả đạt 95%.', en: null },
  keywords: ['Nhận dạng chữ', 'Học sâu', 'học sâu'], program: 'Khoa học máy tính',
};
async function draft(user = student) {
  const created = await call(user, 'POST', '/v1/submissions', { targetId: target });
  expect(created.status, created.text).toBe(201);
  return created.body;
}
/** Bản nháp đủ mục, đã có toàn văn quét xong. */
async function ready(user = student, lecturer = advisor) {
  const created = await draft(user);
  const saved = await call(user, 'PUT', `/v1/submissions/${created.id}`, { metadata: METADATA, advisorEmail: lecturer.email.toUpperCase(), version: created.version });
  expect(saved.status, saved.text).toBe(200);
  await attach(user, created.id);
  return (await call(user, 'GET', `/v1/submissions/${created.id}`)).body;
}
async function attach(user: User, id: string, content = pdf, extra: object = {}) {
  const begun = await call(user, 'POST', `/v1/submissions/${id}/uploads`, { fileName: 'luan-van.pdf', size: content.length, ...extra });
  expect(begun.status, begun.text).toBe(201);
  expect((await call(user, 'PUT', `/v1/submissions/uploads/${begun.body.id}/parts/1`, content)).status).toBe(200);
  expect((await call(user, 'POST', `/v1/submissions/uploads/${begun.body.id}/finish`)).body.state).toBe('queued');
  await work(user.school, begun.body.id);
  return begun.body;
}
async function submitted(user = student) {
  const view = await ready(user);
  const sent = await call(user, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version });
  expect(sent.status, sent.text).toBe(200);
  return sent.body;
}
async function atLibrary() {
  const view = await submitted();
  const advised = await call(advisor, 'POST', `/v1/submissions/${view.id}/advisor`, { decision: 'approve', version: view.version });
  expect(advised.status, advised.text).toBe(200);
  return advised.body;
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'nla'), await createSchool(admin, 'nlb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${school.host}`, school.id]);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  }
  await admin.query(`UPDATE tenancy.tenant SET handle_prefix = '20.500.12345' WHERE id = $1`, [a.id]);
  collection = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'ths', '{"vi":"Luận văn thạc sĩ"}') RETURNING id`, [a.id])).rows[0].id;
  target = (await admin.query(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES ($1, $2, 'master', '{"vi":"Luận văn thạc sĩ"}') RETURNING id`, [a.id, collection])).rows[0].id;
  const collectionB = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'ths', '{"vi":"x"}') RETURNING id`, [b.id])).rows[0].id;
  targetB = (await admin.query(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES ($1, $2, 'master', '{"vi":"x"}') RETURNING id`, [b.id, collectionB])).rows[0].id;
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), S3_ENDPOINT: S3, SECRETS_DIR: secretsDir });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [student, classmate, advisor, otherLecturer, librarian, cataloger, foreigner] = await Promise.all([
    makeUser(a, 'web', { kind: 'postgraduate', orgUnit: 'CNTT' }), makeUser(a, 'web', { kind: 'postgraduate' }),
    makeUser(a, 'web', { kind: 'lecturer' }), makeUser(a, 'web', { kind: 'lecturer' }),
    makeUser(a, 'admin', { role: 'repository_manager' }), makeUser(a, 'admin', { role: 'cataloger' }),
    makeUser(b, 'web', { kind: 'lecturer' }),
  ]);
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
});

describe('Sinh viên soạn và nộp', () => {
  it('Bản nháp tự điền khoa; lưu khi còn trống; nộp thiếu thì chỉ đúng từng mục', async () => {
    expect((await call(student, 'GET', '/v1/submissions/targets')).body).toEqual([{ id: target, degree: 'master', label: 'Luận văn thạc sĩ' }]);
    const created = await draft();
    expect(created).toMatchObject({ state: 'draft', viewer: 'submitter', metadata: { orgUnit: 'CNTT', title: '' }, can: { edit: true, submit: true, advise: false } });
    const empty = await call(student, 'POST', `/v1/submissions/${created.id}/submit`, { agree: false, version: created.version });
    expect(empty.status).toBe(422);
    expect(Object.keys(empty.body.fields).sort()).toEqual(['abstract.vi', 'advisorEmail', 'agree', 'files', 'keywords', 'title', 'year']);
    const saved = await call(student, 'PUT', `/v1/submissions/${created.id}`, { metadata: METADATA, advisorEmail: advisor.email, version: created.version });
    expect(saved.body).toMatchObject({ version: created.version + 1, metadata: { keywords: ['Nhận dạng chữ', 'Học sâu'], abstract: { vi: METADATA.abstract.vi } }, advisor: { email: advisor.email } });
    expect((await admin.query('SELECT title, visibility, kind FROM catalog.instance WHERE id = $1', [created.instanceId])).rows[0])
      .toEqual({ title: METADATA.title, visibility: 'staff', kind: 'thesis' });
    const later = await call(student, 'POST', `/v1/submissions/${created.id}/submit`, { agree: true, version: saved.body.version });
    expect(later.body.fields).toEqual({ files: 'Hãy tải lên toàn văn dạng PDF' });
  });

  it('GVHD phải là giảng viên đang công tác của trường, không phải chính mình', async () => {
    const created = await draft();
    const save = (advisorEmail: string) => call(student, 'PUT', `/v1/submissions/${created.id}`, { metadata: METADATA, advisorEmail, version: created.version });
    for (const email of [classmate.email, student.email, foreigner.email, 'khong-co@x.example', 'sai-dang'].map(String)) {
      expect((await save(email)).body.fields?.advisorEmail, email).toBeTruthy();
    }
    expect((await save(student.email)).body.fields.advisorEmail).toMatch(/Không tìm thấy|Không tự/);
  });

  it('Tệp chưa quét xong thì chưa nộp được; tệp bị từ chối phải cất đi; nộp xong không sửa được nữa', async () => {
    const view = await ready();
    const begun = (await call(student, 'POST', `/v1/submissions/${view.id}/uploads`, { fileName: 'phu-luc.pdf', size: pdf.length, label: 'Phụ lục' })).body;
    expect((await call(student, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version })).body.fields.files).toMatch(/quét xong/);
    expect((await call(student, 'PUT', `/v1/submissions/uploads/${begun.id}/parts/1`, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(pdf.length - 2)]))).body.state).toBe('rejected');
    expect((await call(student, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version })).body.fields.files).toMatch(/bị từ chối/);
    expect((await call(student, 'POST', `/v1/submissions/uploads/${begun.id}/cancel`)).body.state).toBe('cancelled');
    const sent = await call(student, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version });
    expect(sent.body).toMatchObject({ state: 'advisor_review', can: { edit: false }, licenceAgreedAt: expect.any(String), events: [{ from: 'draft', to: 'advisor_review' }] });
    expect(sent.body.files).toMatchObject([{ label: 'Toàn văn', versions: [{ version: 1, pages: 2 }] }]);
    expect((await call(student, 'PUT', `/v1/submissions/${view.id}`, { metadata: METADATA, version: sent.body.version })).status).toBe(409);
    expect((await call(student, 'POST', `/v1/submissions/${view.id}/uploads`, { fileName: 'x.pdf', size: 10 })).status).toBe(409);
    // Chưa công bố thì không ai đọc được, kể cả người nộp qua trình đọc.
    expect((await admin.query('SELECT count(*)::int AS n FROM access.policy p JOIN repository.digital_object o ON o.id = p.digital_object_id WHERE o.instance_id = $1', [view.instanceId])).rows[0].n).toBe(0);
    expect((await call(a, 'GET', `/v1/instances/${view.instanceId}`)).status).toBe(404);
  });
});

describe('Giảng viên hướng dẫn', () => {
  it('Chỉ thấy bản đã nộp ghi mình; trả lại phải có ghi chú; sinh viên sửa, nộp lại thì về lại GVHD', async () => {
    const created = await ready();
    expect((await call(advisor, 'GET', `/v1/submissions/${created.id}`)).status).toBe(404); // chưa nộp
    expect((await call(advisor, 'GET', '/v1/submissions/mine')).body.reviewing.map(({ id }: { id: string }) => id)).not.toContain(created.id);
    const sent = (await call(student, 'POST', `/v1/submissions/${created.id}/submit`, { agree: true, version: created.version })).body;
    const mine = (await call(advisor, 'GET', '/v1/submissions/mine')).body;
    expect(mine.reviewing[0]).toMatchObject({ id: created.id, state: 'advisor_review', title: METADATA.title });
    expect((await call(advisor, 'GET', `/v1/submissions/${created.id}`)).body).toMatchObject({ viewer: 'advisor', can: { advise: true, edit: false }, submitter: { code: expect.any(String) } });
    expect((await call(otherLecturer, 'GET', `/v1/submissions/${created.id}`)).status).toBe(404);
    expect((await call(otherLecturer, 'POST', `/v1/submissions/${created.id}/advisor`, { decision: 'approve', version: sent.version })).status).toBe(404);

    expect((await call(advisor, 'POST', `/v1/submissions/${created.id}/advisor`, { decision: 'changes', note: '  ', version: sent.version })).body.fields).toHaveProperty('note');
    const back = await call(advisor, 'POST', `/v1/submissions/${created.id}/advisor`, { decision: 'changes', note: 'Bổ sung chương 3', version: sent.version });
    expect(back.body).toMatchObject({ state: 'changes_requested', can: { advise: false } });
    const seen = (await call(student, 'GET', `/v1/submissions/${created.id}`)).body;
    expect(seen).toMatchObject({ can: { edit: true }, events: [{ to: 'changes_requested', note: 'Bổ sung chương 3', by: expect.any(String) }, { to: 'advisor_review' }] });
    const fixed = await attach(student, created.id, makePdf({ pages: 3 }), { objectId: seen.files[0].objectId });
    expect(fixed.isNew).toBe(false);
    const again = (await call(student, 'GET', `/v1/submissions/${created.id}`)).body;
    expect(again.files).toMatchObject([{ versions: [{ version: 2, pages: 3 }, { version: 1 }] }]);
    expect((await call(student, 'POST', `/v1/submissions/${created.id}/submit`, { agree: true, version: again.version })).body.state).toBe('advisor_review');
    const ok = await call(advisor, 'POST', `/v1/submissions/${created.id}/advisor`, { decision: 'approve', version: again.version + 1 });
    expect(ok.body.state).toBe('library_review');
  });
});

describe('Thư viện duyệt và công bố', () => {
  it('Hàng chờ chỉ có bản đã nộp; duyệt phải có quyền đọc hợp lệ; công bố: công khai, handle, bộ sưu tập, tìm được', async () => {
    const pending = await draft();
    const view = await atLibrary();
    const queue = (await call(librarian, 'GET', '/v1/repository/submissions')).body.map(({ id }: { id: string }) => id);
    expect(queue).toContain(view.id);
    expect(queue).not.toContain(pending.id);
    expect((await call(librarian, 'GET', `/v1/repository/submissions/${pending.id}`)).status).toBe(404);
    expect((await call(librarian, 'GET', '/v1/repository/submissions?state=bad')).status).toBe(422);
    // Danh sách biên mục không có luận văn đang duyệt.
    const listed = (await call(cataloger, 'GET', `/v1/cataloging/records?q=${encodeURIComponent(METADATA.title)}`)).body;
    expect(JSON.stringify(listed)).not.toContain(view.instanceId);

    const lib = (await call(librarian, 'GET', `/v1/repository/submissions/${view.id}`)).body;
    expect(lib).toMatchObject({ viewer: 'library', can: { decide: true, publish: false }, submitter: { code: expect.any(String) } });
    const fixed = await call(librarian, 'PUT', `/v1/repository/submissions/${view.id}`, { metadata: { ...METADATA, subtitle: 'Bằng mạng tích chập' }, version: lib.version });
    expect(fixed.body.metadata.subtitle).toBe('Bằng mạng tích chập');
    const bad = await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: { level: 'authenticated' }, version: fixed.body.version });
    expect(Object.keys(bad.body.fields)).toEqual(expect.arrayContaining(['access.licenceName', 'access.basis']));
    const embargo = '2099-01-01';
    const approved = await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/decision`, {
      decision: 'approve', note: 'Đạt', access: { ...READ, embargoUntil: embargo }, version: fixed.body.version });
    expect(approved.body).toMatchObject({ state: 'approved', can: { publish: true }, access: { settings: { level: 'authenticated', embargoUntil: embargo } } });
    const changed = (await admin.query(
      `SELECT data FROM platform.outbox WHERE subject = $1 AND type = 'vn.edu.unilib.submission.state_changed.v1' ORDER BY id`, [`submissions/${view.id}`])).rows;
    expect(changed.map(({ data }) => data.state)).toEqual(['advisor_review', 'library_review', 'approved']);
    expect(changed[0].data).toEqual({ submissionId: view.id, personCode: expect.any(String), advisorCode: expect.any(String), state: 'advisor_review' });
    expect(JSON.stringify(changed)).not.toContain(METADATA.title);
    expect(JSON.stringify(changed)).not.toContain('Đạt');
    const [event] = (await admin.query(`SELECT type, data FROM platform.outbox WHERE subject = $1 AND type = 'vn.edu.unilib.submission.approved.v1'`, [`submissions/${view.id}`])).rows;
    expect(event).toMatchObject({ type: 'vn.edu.unilib.submission.approved.v1', data: { submissionId: view.id, personCode: expect.any(String) } });
    expect(JSON.stringify(event.data)).not.toContain(METADATA.title);
    expect((await call(a, 'GET', `/v1/instances/${view.instanceId}`)).status).toBe(404); // duyệt chưa phải công bố

    const published = await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/publish`, { version: approved.body.version });
    expect(published.status, published.text).toBe(200);
    expect(published.body).toMatchObject({ state: 'published', handle: expect.stringMatching(/^20\.500\.12345\/\d+$/), publishedAt: expect.any(String) });
    const record = (await call(a, 'GET', `/v1/instances/${view.instanceId}`)).body;
    expect(record).toMatchObject({ kind: 'thesis', title: METADATA.title, subtitle: 'Bằng mạng tích chập', online: [] }); // đang embargo
    const parts = (await admin.query(`SELECT display_name AS name, role FROM catalog.contribution WHERE instance_id = $1 ORDER BY position`, [view.instanceId])).rows;
    expect(parts.map(({ role }) => role)).toEqual(['author', 'advisor']);
    expect((await admin.query('SELECT collection_id FROM catalog.instance_collection WHERE instance_id = $1', [view.instanceId])).rows).toEqual([{ collection_id: collection }]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM catalog.instance_subject WHERE instance_id = $1`, [view.instanceId])).rows[0].n).toBe(2);
    // Đang embargo: bạn đọc thấy tài liệu và ngày mở, chưa đọc được toàn văn.
    const readings = (await call(classmate, 'GET', `/v1/instances/${view.instanceId}/readings`)).body;
    expect(readings).toMatchObject([{ allow: false, reason: 'embargo', availableFrom: embargo }]);
    expect((await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/publish`, { version: published.body.version })).status).toBe(409);
    // Công bố xong thì là biểu ghi bình thường của biên mục.
    expect(JSON.stringify((await call(cataloger, 'GET', `/v1/cataloging/records?q=${encodeURIComponent(METADATA.title)}`)).body)).toContain(view.instanceId);
  });

  it('Công bố không embargo: thành viên đọc được ngay, khách phải đăng nhập; tìm được bằng nhan đề', async () => {
    const view = await atLibrary();
    const approved = (await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: READ, version: view.version })).body;
    await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/publish`, { version: approved.version });
    expect((await call(a, 'GET', `/v1/instances/${view.instanceId}`)).body.online).toEqual([{ label: 'Toàn văn', access: 'signed_in' }]);
    expect((await call(a, 'GET', `/v1/instances/${view.instanceId}/readings`)).body).toMatchObject([{ allow: false, reason: 'sign_in' }]);
    expect((await call(classmate, 'GET', `/v1/instances/${view.instanceId}/readings`)).body).toMatchObject([{ allow: true }]);
  });

  it('Trả lại, từ chối phải có lý do; từ chối là xong hẳn; hai người quyết cùng lúc không đè nhau', async () => {
    const view = await atLibrary();
    const lib = (await call(librarian, 'GET', `/v1/repository/submissions/${view.id}`)).body;
    expect((await call(librarian, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'reject', version: lib.version })).body.fields).toHaveProperty('note');
    const other = await makeUser(a, 'admin', { role: 'repository_manager' });
    const [first, second] = await Promise.all([
      call(librarian, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'reject', note: 'Nộp nhầm', version: lib.version }),
      call(other, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: READ, version: lib.version }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    expect(loser.body).toMatchObject({ code: 'conflict', current: { state: expect.stringMatching(/rejected|approved/) } });
    const back = await atLibrary();
    const returned = await call(librarian, 'POST', `/v1/repository/submissions/${back.id}/decision`, { decision: 'changes', note: 'Thiếu tóm tắt tiếng Anh', version: back.version });
    expect(returned.body.state).toBe('changes_requested');
    expect((await call(student, 'GET', `/v1/submissions/${back.id}`)).body.events[0]).toMatchObject({ note: 'Thiếu tóm tắt tiếng Anh' });
  });
});

describe('Ai được làm', () => {
  it('Chưa đăng nhập, người không liên quan, sai vai trò, sai ứng dụng, gọi chéo trường: đều bị chặn', async () => {
    const view = await atLibrary();
    const objectId = view.files[0].objectId;
    for (const [method, path, body] of [
      ['GET', `/v1/submissions/${view.id}`, undefined], ['PUT', `/v1/submissions/${view.id}`, { metadata: METADATA, version: view.version }],
      ['POST', `/v1/submissions/${view.id}/uploads`, { fileName: 'x.pdf', size: 10, objectId }], ['POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version }],
      ['POST', `/v1/submissions/${view.id}/advisor`, { decision: 'approve', version: view.version }],
    ] as const) {
      expect((await call(a, method, path, body)).status, path).toBe(401);
      for (const who of [classmate, otherLecturer]) expect((await call(who, method, path, body)).status, path).toBe(404);
      expect((await call(foreigner, method, path, body)).status, path).toBe(404);
    }
    const library = [
      ['GET', '/v1/repository/submissions', undefined], ['GET', `/v1/repository/submissions/${view.id}`, undefined],
      ['PUT', `/v1/repository/submissions/${view.id}`, { metadata: METADATA, version: view.version }],
      ['POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: READ, version: view.version }],
      ['POST', `/v1/repository/submissions/${view.id}/publish`, { version: view.version }],
    ] as const;
    const webLibrarian = await makeUser(a, 'web', { role: 'repository_manager' });
    for (const [method, path, body] of library) {
      expect((await call(a, method, path, body)).status, path).toBe(401);
      for (const who of [cataloger, webLibrarian, advisor]) expect((await call(who, method, path, body)).status, path).toBe(403);
    }
    const foreignLibrarian = await makeUser(b, 'admin', { role: 'repository_manager' });
    expect((await call(foreignLibrarian, 'GET', `/v1/repository/submissions/${view.id}`)).status).toBe(404);
    expect((await call(foreignLibrarian, 'GET', '/v1/repository/submissions?state=all')).body.map(({ id }: { id: string }) => id)).not.toContain(view.id);
    expect((await call(foreigner, 'POST', '/v1/submissions', { targetId: target })).body.fields.targetId).toBeTruthy();
    expect((await call(student, 'POST', '/v1/submissions', { targetId: targetB })).body.fields.targetId).toBeTruthy();
    // Người khác không gửi được tệp vào lượt tải của người nộp.
    const created = await draft();
    const begun = (await call(student, 'POST', `/v1/submissions/${created.id}/uploads`, { fileName: 'x.pdf', size: pdf.length })).body;
    expect((await call(classmate, 'PUT', `/v1/submissions/uploads/${begun.id}/parts/1`, pdf)).status).toBe(404);
    expect((await call(classmate, 'POST', `/v1/submissions/uploads/${begun.id}/cancel`)).status).toBe(404);
    // Đường tải của biên mục không nhận lượt của sinh viên.
    expect((await call(cataloger, 'PUT', `/v1/cataloging/uploads/${begun.id}/parts/1`, pdf)).status).toBe(404);
  });

  it('Biên mục viên không công bố được biểu ghi của luận văn chưa duyệt', async () => {
    const view = await atLibrary();
    const [record] = (await admin.query('SELECT version FROM catalog.instance WHERE id = $1', [view.instanceId])).rows;
    const tried = await call(cataloger, 'PUT', `/v1/cataloging/records/${view.instanceId}/visibility`, { visibility: 'public', version: record.version });
    expect(tried.body).toMatchObject({ code: 'submission' });
    expect((await admin.query('SELECT visibility FROM catalog.instance WHERE id = $1', [view.instanceId])).rows[0].visibility).toBe('staff');
  });
});

describe('Loại nhận nộp', () => {
  const path = '/v1/repository/submission-targets';
  const fields = () => ({ label: 'Khoá luận tốt nghiệp', degree: 'bachelor', collectionId: collection, open: true });

  it('Thủ thư kho số thêm, đóng loại; đóng rồi thì sinh viên không chọn được', async () => {
    const added = await call(librarian, 'POST', `${path}/new`, fields());
    expect(added.status, added.text).toBe(200);
    const made = added.body.targets.find(({ label }: { label: string }) => label === 'Khoá luận tốt nghiệp');
    const choices = async () => (await call(student, 'GET', '/v1/submissions/targets')).body.map(({ id }: { id: string }) => id);
    expect(await choices()).toContain(made.id);
    expect((await call(librarian, 'PUT', `${path}/${made.id}`, { ...fields(), open: false })).status).toBe(200);
    expect(await choices()).not.toContain(made.id);
    expect((await call(student, 'POST', '/v1/submissions', { targetId: made.id })).status).toBe(422);
  });

  it('Vai trò khác, trường khác không làm được; thiếu mục thì chỉ đúng mục', async () => {
    for (const user of [cataloger, student, advisor]) expect((await call(user, 'GET', path)).status).toBe(403);
    const bad = await call(librarian, 'POST', `${path}/new`, {});
    expect(Object.keys(bad.body.fields).sort()).toEqual(['collectionId', 'degree', 'label', 'open']);
    // Loại và bộ sưu tập của trường B không thấy được từ trường A.
    expect((await call(librarian, 'PUT', `${path}/${targetB}`, fields())).status).toBe(404);
    const other = (await admin.query('SELECT collection_id AS id FROM repository.submission_target WHERE id = $1', [targetB])).rows[0].id;
    expect((await call(librarian, 'POST', `${path}/new`, { ...fields(), collectionId: other })).status).toBe(422);
  });
});

describe('Đọc thử khi duyệt', () => {
  const object = async (instanceId: string): Promise<string> =>
    (await admin.query('SELECT id FROM repository.digital_object WHERE instance_id = $1', [instanceId])).rows[0].id;
  const read = async (user: User | School, id: string) => {
    await ensurePages(admin, id); // tài liệu chỉ đọc được phát bằng ảnh trang, phải dựng xong
    return call(user, 'POST', '/v1/read-sessions', { objectId: id });
  };
  /** Cùng người thủ thư, đăng nhập ở cổng bạn đọc. */
  const atPortal = async (user: User): Promise<User> => {
    const { rows } = await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1', [user.id]);
    return { ...user, token: await idp.accessToken(rows[0].idp_subject, `web-${user.school.slug}`) };
  };

  it('GVHD đọc được lúc đang chờ mình, không tải về được; người khác không biết có tài liệu', async () => {
    const view = await ready();
    const id = await object(view.instanceId);
    expect((await read(advisor, id)).status).toBe(404); // chưa nộp
    await call(student, 'POST', `/v1/submissions/${view.id}/submit`, { agree: true, version: view.version });
    const opened = await read(advisor, id);
    expect(opened.body, opened.text).toMatchObject({ allow: true, download: false, watermark: true, session: { watermarkCode: expect.any(String) } });
    expect((await call(advisor, 'GET', `/v1/digital-objects/${id}`)).body).toMatchObject({ reviewing: true, title: METADATA.title, openUrl: null });
    for (const user of [otherLecturer, classmate, cataloger, librarian, foreigner, a]) expect((await read(user, id)).status).toBe(404);
    // Đồng ý xong thì hết lượt đọc thử, kể cả phiên đang mở.
    const decided = await call(advisor, 'POST', `/v1/submissions/${view.id}/advisor`, { decision: 'approve', version: view.version + 1 });
    expect(decided.status).toBe(200);
    expect((await read(advisor, id)).status).toBe(404);
    expect((await call(advisor, 'POST', '/v1/read-sessions/renew', { ticket: opened.body.session.ticket })).body).toMatchObject({ allow: false, session: null });
  });

  it('Thủ thư kho số phải bấm đọc thử ở ứng dụng quản trị; hết vai trò hay hết hạn thì thôi', async () => {
    const view = await atLibrary();
    const id = await object(view.instanceId);
    const portal = await atPortal(librarian);
    const path = `/v1/repository/submissions/${view.id}/preview`;
    expect((await read(portal, id)).status).toBe(404); // có vai trò nhưng chưa qua ứng dụng quản trị
    for (const user of [portal, cataloger, advisor]) expect((await call(user, 'POST', path)).status).toBe(403);
    const granted = await call(librarian, 'POST', path);
    expect(granted.body.urls[id], granted.text).toContain(encodeURIComponent(`/vi/doc/${id}`));
    expect((await read(portal, id)).body).toMatchObject({ allow: true, download: false, watermark: true });
    expect((await read(classmate, id)).status).toBe(404); // giấy phép đọc thử là của riêng một người

    await admin.query(`UPDATE access.review_grant SET expires_at = now() - interval '1 minute' WHERE person_id = $1`, [librarian.id]);
    expect((await read(portal, id)).status).toBe(404);
    await call(librarian, 'POST', path);
    await admin.query(`UPDATE iam.role_grant SET expires_at = now() - interval '1 minute' WHERE person_id = $1`, [librarian.id]);
    expect((await read(portal, id)).status).toBe(404);
    await admin.query('UPDATE iam.role_grant SET expires_at = NULL WHERE person_id = $1', [librarian.id]);
    expect((await read(portal, id)).status).toBe(200);
  });
});
