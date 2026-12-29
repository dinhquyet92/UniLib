import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ACCESS_RULE, type AccessRule } from '../src/auth/access.js';
import { RoleRegistry } from '../src/auth/public.js';
import { Database } from '../src/database/database.js';
import { createPool } from '../src/database/pool.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { FeatureFlag } from '../src/modules/events/public/features.js';
import { PageIndexer } from '../src/modules/fulltext/public.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { Restrictions } from '../src/modules/repository/restrictions.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { ensurePages } from './pages.js';
import { makePdf } from './pdf.mjs';
import { createSchool, type School } from './schools.js';

// Hạn chế công bố (docs/dac-ta/phap-ly-vn.md, mục 3.6 và 8). PostgreSQL, SeaweedFS, ClamAV và OpenSearch đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';
const GATEWAY = 'k'.repeat(40);
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-hc-'));
const pdf = makePdf({ pages: 2 });
/** Dấu có trong nhan đề, tóm tắt, từ khoá, tên tệp và chữ trong tài liệu; không nơi nào khác có. */
const MARK = 'qwzxkv';
/** API kiểu DSpace chép lại câu tìm trong trả lời, nên tìm bằng phần khác của nhan đề. */
const QUERY = encodeURIComponent('Vật liệu');
const TITLE = `Vật liệu ${MARK} chịu nhiệt`;
const OPEN = { level: 'open', basis: 'author_grant', licenceName: 'Thoả thuận nộp luận văn', validFrom: '2020-01-01' };
const METADATA = {
  title: TITLE, subtitle: null, language: 'vi', year: 2026,
  abstract: { vi: `Tóm tắt về ${MARK}.`, en: null }, keywords: [`Từ khoá ${MARK}`], program: 'Vật lý',
};

interface User { readonly school: School; readonly token: string; readonly id: string; readonly email: string; readonly code: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let worker: pg.Pool;
let runner: TenantRunner;
let a: School;
let target: string;
let library: string;
let machine: string;
let student: User;
let advisor: User;
let member: User;
let manager: User; // thủ thư kho số, không có vai trò tài liệu hạn chế
let keeper: User; // chỉ có vai trò tài liệu hạn chế
let second: User;
let everything: User; // mọi vai trò trừ repository_restricted
let cataloger: User;

async function makeUser(client: 'admin' | 'web', { roles = [], kind }: { roles?: readonly string[]; kind?: string } = {}): Promise<User> {
  const sub = randomUUID();
  const email = `${sub.slice(0, 8)}@${a.slug}.example`;
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, email) VALUES ($1, $2, $2, $3, $4) RETURNING id`, [a.id, sub, `Người ${sub.slice(0, 4)}`, email]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [a.id, rows[0].id, role]);
  if (kind) await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, daterange('2020-01-01', NULL))`, [a.id, rows[0].id, kind]);
  return { school: a, token: await idp.accessToken(sub, `${client}-${a.slug}`), id: rows[0].id, email, code: sub };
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
const inSchool = <T>(job: () => Promise<T>) => app.get(TenantContext).run(a, job);
const rowsOf = async (text: string, ...values: unknown[]) => (await admin.query(text, values)).rows;

interface Thesis { readonly id: string; readonly instanceId: string; readonly objectId: string; readonly fileId: string }
async function submitted(agree = true): Promise<{ id: string; instanceId: string; version: number }> {
  const created = await call(student, 'POST', '/v1/submissions', { targetId: target, stateSecret: false });
  expect(created.status, created.text).toBe(201);
  const { id } = created.body;
  await call(student, 'PUT', `/v1/submissions/${id}`, { metadata: METADATA, advisorEmail: advisor.email, version: created.body.version });
  const begun = await call(student, 'POST', `/v1/submissions/${id}/uploads`, { fileName: `${MARK}.pdf`, size: pdf.length });
  await call(student, 'PUT', `/v1/submissions/uploads/${begun.body.id}/parts/1`, pdf);
  await call(student, 'POST', `/v1/submissions/uploads/${begun.body.id}/finish`);
  await inSchool(() => app.get(Ingestion, { strict: false }).next(new AbortController().signal, begun.body.id));
  const view = (await call(student, 'GET', `/v1/submissions/${id}`)).body;
  if (!agree) return view;
  const sent = await call(student, 'POST', `/v1/submissions/${id}/submit`, { agree: true, version: view.version });
  expect(sent.status, sent.text).toBe(200);
  return sent.body;
}
async function atLibrary() {
  const view = await submitted();
  const advised = await call(advisor, 'POST', `/v1/submissions/${view.id}/advisor`, { decision: 'approve', version: view.version });
  expect(advised.status, advised.text).toBe(200);
  return advised.body as { id: string; instanceId: string; version: number; files: { objectId: string }[] };
}
async function published(access: object = OPEN): Promise<Thesis> {
  const view = await atLibrary();
  const approved = await call(manager, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access, version: view.version });
  expect(approved.status, approved.text).toBe(200);
  const done = await call(manager, 'POST', `/v1/repository/submissions/${view.id}/publish`, { version: approved.body.version });
  expect(done.status, done.text).toBe(200);
  const objectId = view.files[0]!.objectId;
  const [file] = await rowsOf(`SELECT id FROM repository.file WHERE digital_object_id = $1 AND role = 'reading'`, objectId);
  await admin.query(`INSERT INTO repository.page_text (tenant_id, file_id, page, body) VALUES ($1, $2, 1, $3) ON CONFLICT DO NOTHING`, [a.id, file.id, `Chương 1. Khảo sát ${MARK} ở nhiệt độ cao.`]);
  await ensurePages(admin, objectId);
  return { id: view.id, instanceId: view.instanceId, objectId, fileId: file.id };
}
const FIELDS = { kind: 'hidden', basis: 'Theo thoả thuận với đơn vị tài trợ', documentRef: 'QĐ-01', reviewOn: '2199-01-01' };
const restrict = (instanceId: string, change: object = {}) => call(keeper, 'POST', '/v1/repository/restrictions/new', { instanceId, ...FIELDS, ...change });
const found = (reply: { body: { restrictions: { instanceId: string }[] } }, instanceId: string) => reply.body.restrictions.find((r) => r.instanceId === instanceId) as never as { id: string; version: number; [key: string]: unknown };

/** Lập chỉ mục mọi thứ đang chờ, rồi hỏi thẳng OpenSearch mọi chỉ mục của trường. */
async function index() {
  await runner.runFor(a.id, async () => {
    while ((await app.get(Indexer, { strict: false }).drain()) > 0);
    while ((await app.get(PageIndexer, { strict: false }).drain()) > 0);
  });
  await fetch(`${OPENSEARCH}/${a.slug}-*/_refresh`, { method: 'POST' });
}
async function inIndex(): Promise<number> {
  const reply = await fetch(`${OPENSEARCH}/${a.slug}-*/_search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 0, query: { query_string: { query: MARK, fields: ['*'], lenient: true } } }),
  });
  return (await reply.json()).hits.total.value;
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'hc');
  await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now()), ($3, $2, 'repo', true, now())`, [`media.${a.host}`, a.id, `repo.${a.host}`]);
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    a.id, { issuer: idp.issuer, web_client_id: `web-${a.slug}`, admin_client_id: `admin-${a.slug}`, code_claim: 'student_code' }]);
  await provisionTenant(a.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  await admin.query(`UPDATE tenancy.tenant SET handle_prefix = '20.500.33333' WHERE id = $1`, [a.id]);
  const [collection] = await rowsOf(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'ts', '{"vi":"Luận án"}') RETURNING id`, a.id);
  [{ id: target }] = await rowsOf(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES ($1, $2, 'doctor', '{"vi":"Luận án tiến sĩ"}') RETURNING id`, a.id, collection.id) as [{ id: string }];
  [{ id: library }] = await rowsOf(`SELECT id FROM iam.library WHERE tenant_id = $1`, a.id) as [{ id: string }];
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: GATEWAY, S3_ENDPOINT: S3, SECRETS_DIR: secretsDir, OPENSEARCH_URL: OPENSEARCH,
  });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
  const features = app.get(DiscoveryService, { strict: false }).getProviders().flatMap(({ instance }) => (instance instanceof FeatureFlag ? [instance.key] : []));
  await admin.query('INSERT INTO platform.feature (tenant_id, key, enabled) SELECT $1, key, true FROM unnest($2::text[]) AS key', [a.id, features]);
  const roles = app.get(RoleRegistry).list().map(({ role }) => role).filter((role) => role !== 'repository_restricted');
  [student, advisor, member, manager, keeper, second, everything, cataloger] = await Promise.all([
    makeUser('web', { kind: 'postgraduate' }), makeUser('web', { kind: 'lecturer' }), makeUser('web', { kind: 'undergraduate' }),
    makeUser('admin', { roles: ['repository_manager'] }), makeUser('admin', { roles: ['repository_restricted'] }), makeUser('admin', { roles: ['repository_restricted'] }),
    makeUser('admin', { roles }), makeUser('admin', { roles: ['cataloger'] }),
  ]);
  const scopes = [...new Set(routes().flatMap(({ rule }) => (typeof rule === 'object' && 'machine' in rule ? [rule.machine] : [])))];
  await admin.query(`INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes, library_id) VALUES ($1, $2, $2, $3, $4)`, [a.id, `may-${a.slug}`, scopes, library]);
  machine = await idp.accessToken(`may-${a.slug}`, `may-${a.slug}`, { aut: 'APPLICATION', scope: scopes.join(' ') });
}, 60_000);
afterAll(async () => {
  for (const name of Object.keys(await (await fetch(`${OPENSEARCH}/${a.slug}-*/_alias`)).json())) await fetch(`${OPENSEARCH}/${name}`, { method: 'DELETE' });
  await app?.close();
  await Promise.all([idp?.stop(), worker?.end(), admin?.end()]);
  delete process.env.OPENSEARCH_URL;
  rmSync(secretsDir, { recursive: true });
});

interface Route { readonly path: string; readonly rule: AccessRule }
/** Mọi endpoint GET đang có, lấy từ chính ứng dụng: endpoint mới tự vào phần quét. */
function routes(): Route[] {
  return app.get(DiscoveryService, { strict: false }).getControllers().flatMap(({ instance, metatype }) => {
    if (!instance || !metatype) return [];
    const prototype = Object.getPrototypeOf(instance);
    const bases = [Reflect.getMetadata('path', metatype) ?? ''].flat() as string[];
    return new MetadataScanner().getAllMethodNames(prototype).flatMap((name) => {
      const handler = prototype[name];
      if (Reflect.getMetadata('method', handler) !== RequestMethod.GET) return [];
      const rule = (Reflect.getMetadata(ACCESS_RULE, handler) ?? Reflect.getMetadata(ACCESS_RULE, metatype)) as AccessRule;
      return bases.flatMap((base) => ([Reflect.getMetadata('path', handler) ?? ''].flat() as string[]).map((path) => ({
        path: `/${[base, path].join('/')}`.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1'), rule,
      })));
    });
  });
}

/** Gọi mọi endpoint GET bằng mọi mã liên quan tới luận án, như khách, bạn đọc, thủ thư và máy. Trả về nơi còn lộ dấu. */
async function sweep(ids: readonly string[]): Promise<string[]> {
  const leaks = new Set<string>();
  const oai = 'verb=ListRecords&metadataPrefix=oai_dc';
  for (const { path } of routes()) {
    const params = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]!);
    const pool = params.length === 0 ? [''] : ids;
    const urls = pool.map((id) => path.replace(/:(\w+)/g, (_, name: string) => (name === 'n' ? '0' : name === 'code' ? member.code : name === 'prefix' ? '20.500.33333' : name === 'suffix' ? '1' : id)));
    const queries = params.length ? [''] : ['', `?q=${MARK}`, `?query=${QUERY}`, '?state=all', '?status=withdrawn', '?tab=approved', `?${oai}`, `?resource=${a.host}`, `?barcode=HC-1`];
    for (const url of new Set(urls)) for (const query of queries) for (const user of [null, member, everything, machine]) {
      const reply = await call(user, 'GET', url + query);
      if (reply.text.toLowerCase().includes(MARK)) leaks.add(path);
    }
  }
  return [...leaks].sort();
}

describe('Tài liệu bị ẩn không lộ ở đâu', () => {
  it('Quét mọi endpoint, chỉ mục, sự kiện: trước khi ẩn thì thấy, ẩn rồi thì không còn nhan đề hay chữ nào', async () => {
    const thesis = await published();
    await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, 'HC-1')`, [a.id, thesis.instanceId, library]);
    const [item] = await rowsOf(`SELECT id FROM catalog.item WHERE tenant_id = $1 AND barcode = 'HC-1'`, a.id);
    await admin.query(`INSERT INTO circulation.loan (tenant_id, person_id, item_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + interval '7 days', '{}')`, [a.id, member.id, item.id, library]);
    const [heading] = await rowsOf(`SELECT id FROM catalog.authority WHERE tenant_id = $1 AND label LIKE $2`, a.id, `%${MARK}`);
    const ids = [thesis.id, thesis.instanceId, thesis.objectId, thesis.fileId, member.id, item.id, heading.id];
    await index();
    const before = await sweep(ids);
    // Đối chứng: phép quét phải thật sự nhìn thấy tài liệu ở các đường chính, không thì phần dưới đạt rỗng.
    expect(before).toEqual(expect.arrayContaining([
      '/server/oai/request', '/server/api/core/items/:id', '/server/api/discover/search/objects', '/v1/search', '/v1/instances/:id', '/v1/seo/feed',
      '/v1/cataloging/records', '/v1/cataloging/records/:id', '/v1/repository/submissions', '/v1/repository/submissions/:id', '/v1/browse/titles',
    ]));
    expect(await inIndex()).toBeGreaterThan(1);
    const opened = await call(member, 'POST', '/v1/read-sessions', { objectId: thesis.objectId });
    expect(opened.body).toMatchObject({ allow: true });
    const ticket = opened.body.session.ticket as string;
    const grant = () => call(GATEWAY, 'POST', '/v1/media/grant', { ticket, device: 'd'.repeat(43), purpose: 'open', bytes: 10 });
    expect((await call(GATEWAY, 'POST', '/v1/media/public', { objectId: thesis.objectId })).body).toMatchObject({ ok: true });

    const set = await restrict(thesis.instanceId);
    expect(set.status, set.text).toBe(200);
    await index();
    expect(await sweep(ids)).toEqual([]);
    expect(await inIndex()).toBe(0);

    // Không byte nào: phiên đang đọc, phiên mới, tệp công khai qua gateway, tìm trong tài liệu, xin bản sao.
    expect((await grant()).body).not.toMatchObject({ ok: true });
    for (const user of [null, member, student, advisor, everything, keeper]) {
      expect((await call(user, 'POST', '/v1/read-sessions', { objectId: thesis.objectId })).body?.allow ?? false).toBe(false);
    }
    expect((await call(member, 'POST', '/v1/read-sessions/renew', { ticket })).body?.allow ?? false).toBe(false);
    expect((await call(member, 'POST', '/v1/read-sessions/search', { ticket, q: MARK })).text).not.toContain(MARK);
    expect((await call(GATEWAY, 'POST', '/v1/media/public', { objectId: thesis.objectId })).body).not.toMatchObject({ ok: true });
    expect((await call(member, 'GET', `/v1/copy-requests/options/${thesis.instanceId}`)).body).toEqual({ files: [] });
    // OAI báo đã xoá, để kho khác gỡ theo.
    const oai = await call(null, 'GET', '/server/oai/request?verb=ListRecords&metadataPrefix=oai_dc');
    expect(oai.text).toContain('status="deleted"');
    // Sự kiện ra ngoài (webhook lấy từ đây) và nhật ký của việc hạn chế chỉ có mã.
    const events = await rowsOf('SELECT type, data FROM platform.outbox WHERE tenant_id = $1', a.id);
    expect(events.map(({ type }) => type)).toContain('vn.edu.unilib.instance.withdrawn.v1');
    expect(JSON.stringify(events)).not.toContain(MARK);
    const log = await rowsOf(`SELECT action, detail FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'repository.restriction.%'`, a.id);
    expect(log).toEqual([{ action: 'repository.restriction.create', detail: { restrictionId: expect.any(String), kind: 'hidden', closed: 1, withdrawn: true } }]);

    // Biên mục nhập lại đúng nhan đề đó: không được báo "trùng với" biểu ghi đang ẩn.
    const form = { kind: 'thesis', title: TITLE, subtitle: null, language: 'vi', publisher: null, publishedYear: null, abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [] };
    expect((await call(cataloger, 'POST', '/v1/cataloging/records', { form })).status).toBe(201);

    // Người có vai trò vẫn thấy, và chỉ ở mục của mình.
    expect(found(await call(keeper, 'GET', '/v1/repository/restrictions?tab=active'), thesis.instanceId)).toMatchObject({ title: TITLE, state: 'active', kind: 'hidden' });
    expect((await call(manager, 'GET', '/v1/repository/restrictions')).status).toBe(403);
    expect((await call(cataloger, 'GET', '/v1/repository/restrictions')).status).toBe(403);
    const queue = (await call(manager, 'GET', '/v1/repository/submissions?state=all')).body as { id: string; title: string; restricted: boolean }[];
    expect(queue.find(({ id }) => id === thesis.id)).toMatchObject({ title: 'Đề tài hạn chế', restricted: true });
    expect((await call(manager, 'GET', `/v1/repository/submissions/${thesis.id}`)).body).toMatchObject({ code: 'restricted' });
  }, 300_000);
});

describe('CSDL và biên mục không mở lại được', () => {
  it('Biên mục: không thấy biểu ghi ẩn; hạn chế toàn văn vẫn thấy nhưng chỉ để được mức đóng', async () => {
    const thesis = await published();
    expect((await restrict(thesis.instanceId, { kind: 'fulltext' })).status).toBe(200);
    // Toàn văn bị hạn chế: nhan đề vẫn công khai, tệp thì không ai đọc.
    expect((await call(null, 'GET', `/v1/instances/${thesis.instanceId}`)).text).toContain(MARK);
    expect((await call(member, 'POST', '/v1/read-sessions', { objectId: thesis.objectId })).body).toMatchObject({ allow: false, reason: 'closed' });
    const section = (await call(cataloger, 'GET', `/v1/cataloging/records/${thesis.instanceId}/online`)).body;
    const [doc] = section.documents;
    const open = await call(cataloger, 'PUT', `/v1/cataloging/digital-objects/${doc.id}/policy`, { label: doc.label, version: doc.policy.version, policy: OPEN });
    expect(open).toMatchObject({ status: 409, body: { code: 'restricted' } });
    await expect(admin.query(`UPDATE access.policy SET level = 'open' WHERE digital_object_id = $1`, [thesis.objectId])).rejects.toMatchObject({ code: 'P0001' });
    // Nâng lên mức ẩn: sửa được; hạ xuống thì phải gỡ bằng hai người.
    const row = found(await call(keeper, 'GET', '/v1/repository/restrictions?tab=active'), thesis.instanceId);
    const raised = await call(keeper, 'PUT', `/v1/repository/restrictions/${row.id}`, { ...FIELDS, version: row.version });
    expect(raised.status, raised.text).toBe(200);
    expect((await call(keeper, 'PUT', `/v1/repository/restrictions/${row.id}`, { ...FIELDS, kind: 'fulltext', version: row.version + 1 })).body.fields).toHaveProperty('kind');
    for (const path of [`records/${thesis.instanceId}`, `records/${thesis.instanceId}/online`, `records/${thesis.instanceId}/history`]) {
      expect((await call(cataloger, 'GET', `/v1/cataloging/${path}`)).status, path).toBe(404);
    }
    await expect(admin.query(`UPDATE catalog.instance SET visibility = 'public' WHERE id = $1`, [thesis.instanceId])).rejects.toMatchObject({ code: 'P0001' });
  });

  it('Gỡ cần hai người; gỡ xong không tự mở lại; sau đó mở tay được', async () => {
    const thesis = await published();
    await restrict(thesis.instanceId);
    const row = found(await call(keeper, 'GET', '/v1/repository/restrictions?tab=active'), thesis.instanceId);
    const url = `/v1/repository/restrictions/${row.id}`;
    expect((await call(second, 'POST', `${url}/lift`, { decision: 'approve', version: row.version })).status).toBe(409); // chưa ai đề nghị
    expect((await call(keeper, 'POST', `${url}/lift-request`, { version: row.version })).body.fields).toHaveProperty('reason');
    const asked = await call(keeper, 'POST', `${url}/lift-request`, { reason: 'Hết thời hạn', version: row.version });
    expect(found(asked, thesis.instanceId)).toMatchObject({ can: { lift: false, requestLift: false } });
    expect((await call(keeper, 'POST', `${url}/lift`, { decision: 'approve', version: row.version + 1 })).body).toMatchObject({ code: 'two_people' });
    expect((await call(second, 'POST', `${url}/lift`, { decision: 'approve', version: row.version })).body).toMatchObject({ code: 'conflict' });
    const lifted = await call(second, 'POST', `${url}/lift`, { decision: 'approve', version: row.version + 1 });
    expect(lifted.status, lifted.text).toBe(200);
    expect(found(lifted, thesis.instanceId)).toBeUndefined();
    expect(await rowsOf(`SELECT i.visibility, p.level FROM catalog.instance i JOIN repository.digital_object o ON o.instance_id = i.id JOIN access.policy p ON p.digital_object_id = o.id WHERE i.id = $1`, thesis.instanceId))
      .toEqual([{ visibility: 'withdrawn', level: 'closed' }]);
    const record = (await call(cataloger, 'GET', `/v1/cataloging/records/${thesis.instanceId}`)).body;
    expect((await call(cataloger, 'PUT', `/v1/cataloging/records/${thesis.instanceId}/visibility`, { visibility: 'public', version: record.version })).status).toBeLessThan(300);
    const [doc] = (await call(cataloger, 'GET', `/v1/cataloging/records/${thesis.instanceId}/online`)).body.documents;
    expect((await call(cataloger, 'PUT', `/v1/cataloging/digital-objects/${doc.id}/policy`, { label: doc.label, version: doc.policy.version, policy: OPEN })).status).toBe(200);
    expect((await call(null, 'POST', '/v1/read-sessions', { objectId: thesis.objectId })).body).toMatchObject({ allow: true });
  });

  it('Quá ngày xét lại: chỉ nhắc, tài liệu vẫn đóng', async () => {
    const thesis = await published();
    await restrict(thesis.instanceId);
    await admin.query(`UPDATE repository.restriction SET review_on = '2020-01-01' WHERE instance_id = $1`, [thesis.instanceId]);
    const remind = () => inSchool(() => app.get(Restrictions, { strict: false }).remind());
    expect(await remind()).toBe(1);
    expect(await remind()).toBe(0); // không nhắc dồn
    const letters = await rowsOf(`SELECT person_id AS id, data FROM notification.message WHERE tenant_id = $1 AND template = 'restriction.review_due'`, a.id);
    expect(letters.map(({ id }) => id).sort()).toEqual([keeper.id, second.id].sort());
    expect(letters.every(({ data }) => JSON.stringify(data) === '{}')).toBe(true);
    const list = await call(keeper, 'GET', '/v1/repository/restrictions?tab=active');
    expect(list.body.counts.overdue).toBe(1);
    expect(found(list, thesis.instanceId)).toMatchObject({ overdue: true, state: 'active' });
    expect((await call(null, 'GET', `/v1/instances/${thesis.instanceId}`)).status).toBe(404);
  });
});

describe('Ngừng phát và báo người phụ trách', () => {
  it('Thủ thư kho số bấm được: ẩn, thu hồi khoá, báo, không xoá gì; bấm lại không sao; gỡ thì khoá dùng lại được', async () => {
    const thesis = await published();
    const count = async () => (await rowsOf(`SELECT (SELECT count(*)::int FROM repository.file WHERE digital_object_id = $1) AS files, (SELECT count(*)::int FROM repository.page_text WHERE file_id = $2) AS pages`, thesis.objectId, thesis.fileId))[0];
    const before = await count();
    expect((await call(manager, 'POST', '/v1/repository/restrictions/stop', { instanceId: thesis.instanceId })).body.fields).toHaveProperty('reason');
    expect((await call(manager, 'POST', '/v1/repository/restrictions/stop', { instanceId: randomUUID(), reason: 'x' })).status).toBe(404);
    expect((await call(cataloger, 'POST', '/v1/repository/restrictions/stop', { instanceId: thesis.instanceId, reason: 'x' })).status).toBe(403);
    const stop = () => call(manager, 'POST', '/v1/repository/restrictions/stop', { instanceId: thesis.instanceId, reason: 'Nghi có nội dung mật' });
    expect((await stop()).body).toEqual({ stopped: true, notified: 2 });
    expect((await stop()).body).toEqual({ stopped: true, notified: 0 });
    const keys = () => rowsOf(`SELECT k.revoked_at IS NOT NULL AS revoked FROM repository.file_key k JOIN repository.file f ON f.id = k.file_id WHERE f.digital_object_id = $1`, thesis.objectId);
    expect(await keys()).toEqual([{ revoked: true }]);
    expect(await count()).toEqual(before);
    expect((await call(null, 'GET', `/v1/instances/${thesis.instanceId}`)).status).toBe(404);
    const row = found(await call(keeper, 'GET', '/v1/repository/restrictions?tab=active'), thesis.instanceId);
    expect(row).toMatchObject({ stopped: true, kind: 'hidden', documentRef: null });
    await call(keeper, 'POST', `/v1/repository/restrictions/${row.id}/lift-request`, { reason: 'Đã kiểm tra, không có gì', version: row.version });
    expect((await call(second, 'POST', `/v1/repository/restrictions/${row.id}/lift`, { decision: 'approve', version: row.version + 1 })).status).toBe(200);
    expect(await keys()).toEqual([{ revoked: false }]);
  });
});

describe('Đề nghị, xác nhận, quyết định', () => {
  it('Người nộp đề nghị, GVHD xác nhận, người phụ trách quyết; hàng chờ che nhan đề từ lúc đề nghị ẩn', async () => {
    const view = await atLibrary();
    const url = `/v1/submissions/${view.id}/restriction`;
    expect((await call(student, 'POST', url, { kind: 'hidden' })).body.fields).toHaveProperty('basis');
    expect((await call(member, 'POST', url, { kind: 'hidden', basis: 'x' })).status).toBe(404);
    const proposed = await call(student, 'POST', url, { kind: 'hidden', basis: 'Hợp đồng bảo mật', documentRef: 'HĐ-7' });
    expect(proposed.body).toMatchObject({ restriction: { state: 'proposed', kind: 'hidden' }, can: { proposeRestriction: false, cancelRestriction: true } });
    expect((await call(student, 'POST', url, { kind: 'hidden', basis: 'lần nữa' })).status).toBe(409);
    const pending = found(await call(keeper, 'GET', '/v1/repository/restrictions'), view.instanceId);
    expect(pending).toMatchObject({ state: 'proposed', can: { decide: false } });
    expect((await call(keeper, 'POST', `/v1/repository/restrictions/${pending.id}/decision`, { decision: 'approve', ...FIELDS, version: pending.version })).status).toBe(409);
    for (const [method, path, body] of [['GET', '', undefined], ['POST', '/decision', { decision: 'approve', access: OPEN, version: view.version }], ['POST', '/preview', {}]] as const) {
      expect((await call(manager, method, `/v1/repository/submissions/${view.id}${path}`, body)).body, path).toMatchObject({ code: 'restricted' });
    }
    expect((await call(student, 'POST', `${url}/confirm`, { decision: 'confirm' })).status).toBe(404); // không tự xác nhận
    expect((await call(advisor, 'POST', `${url}/confirm`, { decision: 'confirm' })).body).toMatchObject({ restriction: { state: 'confirmed' }, can: { confirmRestriction: false } });
    const ready = found(await call(keeper, 'GET', '/v1/repository/restrictions'), view.instanceId);
    expect((await call(keeper, 'POST', `/v1/repository/restrictions/${ready.id}/decision`, { decision: 'approve', ...FIELDS, reviewOn: '2020-01-01', version: ready.version })).body.fields).toHaveProperty('reviewOn');
    expect((await call(keeper, 'POST', `/v1/repository/restrictions/${ready.id}/decision`, { decision: 'approve', ...FIELDS, version: ready.version })).status).toBe(200);
    expect((await call(student, 'GET', `/v1/submissions/${view.id}`)).body).toMatchObject({ metadata: { title: TITLE }, restriction: { state: 'active' } });

    // Đọc thử: chỉ người có vai trò; giấy đọc thử không dùng được sau khi mất vai trò.
    const object = view.files[0]!.objectId;
    await ensurePages(admin, object);
    expect((await call(manager, 'POST', `/v1/repository/submissions/${view.id}/preview`)).status).toBe(403);
    expect((await call(keeper, 'POST', '/v1/read-sessions', { objectId: object })).body?.allow ?? false).toBe(false);
    expect((await call(keeper, 'POST', `/v1/repository/submissions/${view.id}/preview`)).body.urls).toHaveProperty(object);
    expect((await call(keeper, 'POST', '/v1/read-sessions', { objectId: object })).body).toMatchObject({ allow: true });
    await admin.query(`UPDATE iam.role_grant SET expires_at = now() - interval '1 minute' WHERE person_id = $1`, [keeper.id]);
    expect((await call(keeper, 'POST', '/v1/read-sessions', { objectId: object })).body?.allow ?? false).toBe(false);
    await admin.query('UPDATE iam.role_grant SET expires_at = NULL WHERE person_id = $1', [keeper.id]);
  });

  it('Tài liệu thường thì người chỉ có vai trò hạn chế không đọc thử được', async () => {
    const view = await atLibrary();
    expect((await call(keeper, 'POST', `/v1/repository/submissions/${view.id}/preview`)).status).toBe(403);
    expect((await call(manager, 'POST', `/v1/repository/submissions/${view.id}/preview`)).status).toBe(200);
  });

  it('GVHD đang duyệt cũng mất quyền đọc khi hạn chế có hiệu lực', async () => {
    const view = await submitted();
    const object = (view as never as { files: { objectId: string }[] }).files[0]!.objectId;
    await ensurePages(admin, object);
    expect((await call(advisor, 'POST', '/v1/read-sessions', { objectId: object })).body).toMatchObject({ allow: true });
    expect((await restrict(view.instanceId, { kind: 'fulltext' })).status).toBe(200);
    expect((await call(advisor, 'POST', '/v1/read-sessions', { objectId: object })).body?.allow ?? false).toBe(false);
    expect((await call(advisor, 'GET', `/v1/digital-objects/${object}`)).text).not.toContain(MARK);
  });

  it('Hạn chế toàn văn vẫn công bố được thông tin mô tả, tệp thì đóng dù lúc duyệt đặt mở; bị ẩn thì không công bố được', async () => {
    const both = await makeUser('admin', { roles: ['repository_manager', 'repository_restricted'] });
    const finish = async (kind: string) => {
      const view = await atLibrary();
      expect((await restrict(view.instanceId, { kind })).status).toBe(200);
      const now = (await call(both, 'GET', `/v1/repository/submissions/${view.id}`)).body;
      const approved = await call(both, 'POST', `/v1/repository/submissions/${view.id}/decision`, { decision: 'approve', access: OPEN, version: now.version });
      expect(approved.status, approved.text).toBe(200);
      return { view, reply: await call(both, 'POST', `/v1/repository/submissions/${view.id}/publish`, { version: approved.body.version }) };
    };
    const partial = await finish('fulltext');
    expect(partial.reply.body).toMatchObject({ state: 'published' });
    expect((await call(null, 'GET', `/v1/instances/${partial.view.instanceId}`)).status).toBe(200);
    expect((await call(member, 'POST', '/v1/read-sessions', { objectId: partial.view.files[0]!.objectId })).body).toMatchObject({ allow: false, reason: 'closed' });
    expect((await finish('hidden')).reply.status).toBe(409);
  });

  it('GVHD không đồng ý thì phải ghi lý do; người nộp tự rút được đề nghị', async () => {
    const view = await atLibrary();
    const url = `/v1/submissions/${view.id}/restriction`;
    await call(student, 'POST', url, { kind: 'fulltext', basis: 'Chờ đăng bài báo' });
    // Đề nghị chỉ hạn chế toàn văn thì chưa che nhan đề, và thủ thư không có vai trò không thấy căn cứ.
    expect((await call(manager, 'GET', `/v1/repository/submissions/${view.id}`)).body).toMatchObject({ metadata: { title: TITLE }, restriction: { kind: 'fulltext', basis: null } });
    expect((await call(advisor, 'POST', `${url}/confirm`, { decision: 'decline' })).body.fields).toHaveProperty('note');
    expect((await call(advisor, 'POST', `${url}/confirm`, { decision: 'decline', note: 'Đã đăng rồi' })).body.restriction).toMatchObject({ state: 'declined', note: 'Đã đăng rồi' });
    await call(student, 'POST', url, { kind: 'fulltext', basis: 'Chờ cấp bằng sáng chế' });
    expect((await call(student, 'POST', `${url}/cancel`)).body.restriction).toMatchObject({ state: 'cancelled' });
    expect((await call(student, 'POST', `${url}/cancel`)).status).toBe(409);
  });

  it('Hai người cùng đặt hạn chế một lúc: chỉ một hạn chế có hiệu lực', async () => {
    const thesis = await published();
    const replies = await Promise.all([restrict(thesis.instanceId), restrict(thesis.instanceId), restrict(thesis.instanceId)]);
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
  });
});

describe('Bí mật nhà nước', () => {
  it('Trả lời có thì không tạo gì, không ghi gì; trường đã bật thì phải trả lời', async () => {
    const count = async () => (await rowsOf(`SELECT (SELECT count(*)::int FROM repository.submission WHERE tenant_id = $1) AS s, (SELECT count(*)::int FROM catalog.instance WHERE tenant_id = $1) AS i,
      (SELECT count(*)::int FROM platform.audit_log WHERE tenant_id = $1) AS l, (SELECT count(*)::int FROM platform.outbox WHERE tenant_id = $1) AS o`, a.id))[0];
    const before = await count();
    expect((await call(student, 'GET', '/v1/submissions/start')).body).toEqual({ askStateSecret: true });
    expect(await call(student, 'POST', '/v1/submissions', { targetId: target, stateSecret: true })).toMatchObject({ status: 409, body: { code: 'state_secret' } });
    expect((await call(student, 'POST', '/v1/submissions', { targetId: target })).body.fields).toHaveProperty('stateSecret');
    expect(await count()).toEqual(before);
  });

  it('Trường tắt tính năng: nộp như cũ, không đề nghị được; hạn chế đang có vẫn được giữ', async () => {
    const thesis = await published();
    await restrict(thesis.instanceId);
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'thesis_compliance'`, [a.id]);
    const created = await call(student, 'POST', '/v1/submissions', { targetId: target });
    expect(created).toMatchObject({ status: 201, body: { period: null, can: { proposeRestriction: false } } });
    expect((await call(student, 'POST', `/v1/submissions/${created.body.id}/restriction`, { kind: 'hidden', basis: 'x' })).status).toBe(404);
    expect((await call(null, 'GET', `/v1/instances/${thesis.instanceId}`)).status).toBe(404);
    await expect(inSchool(() => app.get(Database).transaction((tx) => tx.query({ text: `UPDATE catalog.instance SET visibility = 'public' WHERE id = '${thesis.instanceId}'`, values: [] } as never)))).rejects.toThrow();
    await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'thesis_compliance'`, [a.id]);
  });
});
