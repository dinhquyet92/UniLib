import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { findJobs } from '../src/jobs/background-job.js';
import type { BulkRecord } from '../src/modules/catalog/public/bulk-edit.js';
import { BulkEdits } from '../src/modules/bulk-edit/bulk-edits.js';
import { applyOperations, parseOperations } from '../src/modules/bulk-edit/operations.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5 và 8), với PostgreSQL thật.
interface User { school: School; token: string; personId: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: User; // biên mục toàn trường A
let branch: User; // chỉ biên mục ở một cơ sở của A
let reader: User;
let other: User; // biên mục trường B
const BASE = '/v1/preservation/bulk-edits';
const prefix = `20.500.${Math.floor(100_000 + Math.random() * 800_000)}`;

async function makeUser(school: School, client: string, grants: { role: string; library?: string }[]): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, sub, `Người ${sub.slice(0, 4)}`]);
  for (const { role, library } of grants) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, library ?? null]);
  }
  return { school, token: await idp.accessToken(sub, client), personId: rows[0].id };
}
async function call(user: User | null, method: 'GET' | 'POST', path: string, payload?: object) {
  const reply = await app.inject({
    method, url: `${BASE}${path}`, headers: { host: (user?.school ?? a).host, ...(user && { authorization: `Bearer ${user.token}` }) }, ...(payload && { payload }),
  });
  return { status: reply.statusCode, body: reply.body && /json/.test(String(reply.headers['content-type'])) ? reply.json() : null };
}
async function ok(user: User, method: 'GET' | 'POST', path: string, payload?: object) {
  const reply = await call(user, method, path, payload);
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return reply.body;
}
/** Tạo n biểu ghi công khai ở trường school. */
async function records(school: School, n: number, set: { language?: string; publisher?: string | null; visibility?: string } = {}): Promise<string[]> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, language, publisher, visibility, first_public_at)
     SELECT $1, 'book', 'Sách thử ' || gen_random_uuid(), $3, $4, $5, CASE WHEN $5 = 'staff' THEN NULL ELSE now() END FROM generate_series(1, $2::int) RETURNING id`,
    [school.id, n, set.language ?? 'vi', set.publisher ?? null, set.visibility ?? 'public']);
  return rows.map(({ id }) => id).sort();
}
const row = async (id: string) =>
  (await admin.query(`SELECT language, publisher, title, kind, version, updated_at, updated_at::text AS at,
      ARRAY(SELECT a.label FROM catalog.instance_subject s JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id) WHERE s.instance_id = i.id ORDER BY 1) AS subjects,
      ARRAY(SELECT collection_id FROM catalog.instance_collection WHERE instance_id = i.id ORDER BY 1) AS collections
     FROM catalog.instance i WHERE id = $1`, [id])).rows[0];
const scalar = async (text: string, ...values: unknown[]) => Number((await admin.query(text, values)).rows[0].n);
/** Chạy việc nền như worker cho tới khi hết việc; trả số biểu ghi mỗi lượt. */
async function drain(school: School): Promise<number[]> {
  const [job] = findJobs([app.get(BulkEdits, { strict: false })]);
  expect(job).toMatchObject({ scope: 'tenant', drain: true, name: 'Áp sửa metadata hàng loạt' });
  const runs: number[] = [];
  for (;;) {
    const done = Number(await app.get(TenantContext).run(school, () => job!.run(new AbortController().signal)));
    runs.push(done);
    if (!done || runs.length > 100) return runs;
  }
}
const audits = async (resource: string, action?: string) =>
  (await admin.query(`SELECT action, actor_id AS actor, detail FROM platform.audit_log WHERE resource = $1 AND ($2::text IS NULL OR action = $2) ORDER BY at, id`, [resource, action ?? null])).rows;
const create = async (ids: string[], operations: object[], user = lan) => (await ok(user, 'POST', '', { selection: { ids: ids.join('\n') }, operations })).id as string;
/** Tạo, xem trước, gõ số để áp dụng, chạy việc nền. */
async function run(ids: string[], operations: object[], user = lan) {
  const id = await create(ids, operations, user);
  const preview = await ok(user, 'POST', `/${id}/preview`);
  await ok(user, 'POST', `/${id}/apply`, { confirm: preview.counts.changed, acknowledgeOai: true });
  await drain(user.school);
  return { id, preview, detail: await ok(user, 'GET', `/${id}`) };
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'bka'), await createSchool(admin, 'bkb')];
  idp = await TestIdp.start({});
  for (const [school, p] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${p}-web`, admin_client_id: `${p}-admin`, code_claim: 'student_code' }]);
  }
  await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [a.id, prefix]);
  await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, [a.id, `kho.${a.host}`]);
  const [library] = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows;
  lan = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
  branch = await makeUser(a, 'a-admin', [{ role: 'cataloger', library: library.id }]);
  reader = await makeUser(a, 'a-admin', []);
  other = await makeUser(b, 'b-admin', [{ role: 'cataloger' }]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Thao tác thuần (không cần CSDL)', () => {
  const record: BulkRecord = {
    id: 'x', title: 'Nhan đề', visibility: 'public', collections: ['c1'], updatedAt: 't', derivedKind: 'book', inReview: false,
    form: {
      kind: 'book', title: 'Nhan đề', subtitle: null, language: 'vi', publisher: 'NXB Giáo dục Việt Nam', publishedYear: 2020,
      abstract: { vi: 'Tóm tắt NXB cũ', en: null }, contributors: [{ name: 'Tác giả', role: 'author' }], subjects: ['A'], isbn: [], issn: [], doi: [],
    },
  } as unknown as BulkRecord;
  const parse = (...ops: object[]) => {
    const parsed = parseOperations(ops);
    if ('errors' in parsed) throw new Error(JSON.stringify(parsed.errors));
    return parsed.operations;
  };

  it('Từ chối thao tác ngoài danh mục: nhan đề, tác giả, định danh, quyền đọc, loại không cho đổi', () => {
    for (const bad of [{ type: 'set_title', value: 'x' }, { type: 'set_author', value: 'x' }, { type: 'set_isbn', value: '1' }, { type: 'set_access', level: 'open' },
      { type: 'sql', text: 'DELETE' }, { type: 'set_kind', from: 'thesis', to: 'book' }, { type: 'set_kind', from: 'book', to: 'thesis' },
      { type: 'set_language', value: 'Tiếng Việt' }, { type: 'set_year', value: 99 }, { type: 'replace_text', field: 'title', find: 'a', replace: 'b' },
      { type: 'replace_text', field: 'publisher', find: '', replace: 'b' }, { type: 'add_collection', collectionId: 'khong-phai-uuid' }]) {
      expect('errors' in parseOperations([bad]), JSON.stringify(bad)).toBe(true);
    }
    expect(parseOperations([])).toHaveProperty('errors');
    expect(parseOperations(Array.from({ length: 11 }, () => ({ type: 'set_language', value: 'vi' })))).toHaveProperty('errors');
  });

  it('Chỉ đổi đúng trường được chọn, nhan đề, tác giả và định danh luôn nguyên', () => {
    const out = applyOperations(record, parse({ type: 'add_subject', label: 'B' }, { type: 'set_language', value: 'en' }, { type: 'replace_text', field: 'publisher', find: 'NXB', replace: 'Nhà xuất bản' }));
    expect(Object.keys(out.after).sort()).toEqual(['language', 'publisher', 'subjects']);
    expect(out.write.form).toMatchObject({ title: 'Nhan đề', contributors: [{ name: 'Tác giả', role: 'author' }], isbn: [], language: 'en', publisher: 'Nhà xuất bản Giáo dục Việt Nam', subjects: ['A', 'B'] });
    expect(out.before).toEqual({ language: 'vi', publisher: 'NXB Giáo dục Việt Nam', subjects: ['A'] });
    expect(out.write.collections).toBeNull();
  });

  it('Không đổi gì thì không có gì để ghi; đổi loại chỉ khi đúng loại nguồn', () => {
    expect(applyOperations(record, parse({ type: 'set_language', value: 'vi' }, { type: 'add_subject', label: 'A' }))).toMatchObject({ after: {}, write: { form: null, collections: null } });
    expect(applyOperations(record, parse({ type: 'set_kind', from: 'textbook', to: 'book' })).after).toEqual({});
    expect(applyOperations(record, parse({ type: 'set_kind', from: 'book', to: 'textbook' })).after).toEqual({ kind: 'textbook' });
    expect(applyOperations({ ...record, derivedKind: 'dataset' }, parse({ type: 'set_kind', from: 'book', to: 'textbook' })).error).toMatch(/MARC/);
    expect(applyOperations({ ...record, inReview: true }, parse({ type: 'set_language', value: 'en' })).error).toMatch(/Luận văn/);
  });
});

describe('Ai được dùng', () => {
  it('Cờ tắt thì mọi thao tác ghi bị từ chối, danh sách báo tắt', async () => {
    const [id] = await records(a, 1);
    for (const reply of [await call(lan, 'POST', '', { selection: { ids: id }, operations: [{ type: 'set_language', value: 'en' }] }),
      await call(lan, 'POST', `/${randomUUID()}/preview`), await call(lan, 'POST', `/${randomUUID()}/apply`, {}), await call(lan, 'POST', `/${randomUUID()}/undo`)]) {
      expect([reply.status, reply.body.code]).toEqual([409, 'feature_off']);
    }
    expect((await ok(lan, 'GET', '')).enabled).toBe(false);
    expect((await ok(lan, 'GET', '/options')).enabled).toBe(false);
    expect((await row(id!)).language).toBe('vi');
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'bulk_edit', true)`, [a.id]);
  });

  it('Người phụ trách một cơ sở bị 403, bạn đọc 403, chưa đăng nhập 401, trường khác 401', async () => {
    const [id] = await records(a, 1);
    const body = { selection: { ids: id }, operations: [{ type: 'set_language', value: 'en' }] };
    const edit = await create([id!], [{ type: 'set_language', value: 'en' }]);
    const routes: ['GET' | 'POST', string, object?][] = [['GET', ''], ['GET', '/options'], ['POST', '', body], ['GET', `/${edit}`], ['POST', `/${edit}/preview`], ['POST', `/${edit}/apply`, { confirm: 1 }], ['POST', `/${edit}/undo`]];
    for (const [method, path, payload] of routes) {
      expect([(await call(reader, method, path, payload)).status, `${method} ${path}`]).toEqual([403, `${method} ${path}`]);
      expect((await call(null, method, path, payload)).status).toBe(401);
      expect((await call({ ...other, school: a }, method, path, payload)).status, 'token trường B').toBe(401);
    }
    // Biên mục viên một cơ sở vào được cửa (có vai trò cataloger) nhưng bị chặn ở mọi địa chỉ, với thông điệp rõ.
    for (const [method, path, payload] of routes) {
      const reply = await call(branch, method, path, payload);
      expect([reply.status, reply.body.code], `${method} ${path}`).toEqual([403, 'library_wide_only']);
    }
    expect(await scalar(`SELECT count(*) AS n FROM preservation.bulk_edit WHERE created_by = $1`, branch.personId)).toBe(0);
    expect((await row(id!)).language).toBe('vi');
  });

  it('Trường B không thấy lượt sửa và biểu ghi của trường A', async () => {
    const [id] = await records(a, 1);
    const edit = await create([id!], [{ type: 'set_language', value: 'en' }]);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'bulk_edit', true)`, [b.id]);
    expect((await call(other, 'GET', `/${edit}`)).status).toBe(404);
    expect((await call(other, 'POST', `/${edit}/preview`)).status).toBe(404);
    const created = await call(other, 'POST', '', { selection: { ids: id }, operations: [{ type: 'set_language', value: 'en' }] });
    expect([created.status, created.body.fields?.selection]).toEqual([422, 'Chưa chọn được biểu ghi nào']);
  });
});

describe('Chọn và xem trước', () => {
  it('Chọn bằng bộ lọc, bằng danh sách mã, bằng số định danh; mã lạ được báo lại', async () => {
    const ids = await records(a, 3);
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [a.id, ids[2], `${prefix}/chon`]);
    const op = [{ type: 'set_language', value: 'en' }];
    const byList = await ok(lan, 'POST', '', { selection: { ids: `${ids[0]}, ${ids[1]};\n${ids[0]}  ${prefix}/chon  khong-co-ma  ${randomUUID()}` }, operations: op });
    expect([byList.count, byList.unmatchedCount]).toEqual([3, 2]);
    const filter = await ok(lan, 'POST', '', { selection: { q: 'Sách thử', status: 'public' }, operations: op });
    expect(filter.count).toBeGreaterThanOrEqual(3);
    const none = await call(lan, 'POST', '', { selection: { q: 'khong-co-gi-giong-the-nay-xyz' }, operations: op });
    expect(none.status).toBe(422);
    expect((await call(lan, 'POST', '', { selection: { ids: ids[0] }, operations: [{ type: 'add_collection', collectionId: randomUUID() }] })).body.fields).toEqual({ 'operations.0': 'Không có bộ sưu tập này' });
  });

  it('Xem trước không ghi gì vào biên mục: không đổi biểu ghi, không audit sửa, không sự kiện, không dòng thay đổi', async () => {
    const ids = [...(await records(a, 3, { language: 'vi' })), ...(await records(a, 1, { language: 'en' }))];
    const snapshot = async () => ({
      rows: (await admin.query(`SELECT id, version, updated_at FROM catalog.instance WHERE id = ANY($1) ORDER BY id`, [ids])).rows,
      audits: await scalar(`SELECT count(*) AS n FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'catalog.instance.%'`, a.id),
      outbox: await scalar(`SELECT count(*) AS n FROM platform.outbox WHERE tenant_id = $1`, a.id),
      changes: await scalar(`SELECT count(*) AS n FROM preservation.bulk_change WHERE tenant_id = $1`, a.id),
      subjects: await scalar(`SELECT count(*) AS n FROM catalog.authority WHERE tenant_id = $1`, a.id),
    });
    const before = await snapshot();
    const id = await create(ids, [{ type: 'set_language', value: 'en' }, { type: 'add_subject', label: 'Đề mục chỉ xem thử' }]);
    const preview = await ok(lan, 'POST', `/${id}/preview`);
    expect(preview).toMatchObject({ state: 'previewed', counts: { total: 4, changed: 4, unchanged: 0, errors: 0 }, oaiWarning: false });
    expect(preview.rows).toHaveLength(4);
    expect(preview.rows[0]).toMatchObject({ status: 'changed', changes: { subjects: { from: [], to: ['Đề mục chỉ xem thử'] } } });
    const unchanged = await ok(lan, 'POST', `/${await create(ids, [{ type: 'set_language', value: 'vi' }, { type: 'set_year', value: null }])}/preview`);
    expect(unchanged.counts).toMatchObject({ changed: 1, unchanged: 3 }); // chỉ bản đang là "en" đổi; năm null vốn chưa có thì không tính
    expect(await snapshot()).toEqual(before);
    expect(await audits(`bulk-edits/${id}`)).toHaveLength(1); // chỉ dòng "đã tạo lượt"
  });

  it('Xem trước chia trang, chỉ cho xem 200 dòng đầu nhưng đếm đủ', async () => {
    const ids = await records(a, 230);
    const id = await create(ids, [{ type: 'set_language', value: 'en' }]);
    const first = await ok(lan, 'POST', `/${id}/preview`, { page: 1 });
    expect([first.counts.changed, first.rows.length, first.pages]).toEqual([230, 50, 4]);
    const last = await ok(lan, 'POST', `/${id}/preview`, { page: 4 });
    expect([last.rows.length, last.state]).toEqual([50, 'previewed']);
    expect((await ok(lan, 'POST', `/${id}/preview`, { page: 5 })).rows).toHaveLength(0);
  });

  it('Luận văn đang nộp bị bỏ qua và báo lỗi, không sửa', async () => {
    const [id] = await records(a, 1);
    const [thesis] = (await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'thesis', 'Luận văn đang nộp', 'staff') RETURNING id`, [a.id])).rows;
    const [person] = (await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1 LIMIT 1`, [a.id])).rows;
    const [shelf] = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, '{"vi":"Luận văn"}') RETURNING id`, [a.id, `lv-${randomUUID().slice(0, 8)}`])).rows;
    await admin.query(`INSERT INTO repository.submission (tenant_id, instance_id, submitter_id, collection_id, metadata) VALUES ($1, $2, $3, $4, '{}')`, [a.id, thesis.id, person.id, shelf.id]);
    const edit = await create([id!, thesis.id], [{ type: 'set_language', value: 'en' }]);
    const preview = await ok(lan, 'POST', `/${edit}/preview`);
    expect(preview.counts).toMatchObject({ changed: 1, errors: 1 });
    expect(preview.rows.find((r: { status: string }) => r.status === 'error').message).toMatch(/Luận văn/);
  });
});

describe('Áp dụng theo lô', () => {
  it('Phải xem trước và gõ đúng số biểu ghi mới áp dụng được', async () => {
    const ids = await records(a, 3);
    const id = await create(ids, [{ type: 'set_language', value: 'en' }]);
    const early = await call(lan, 'POST', `/${id}/apply`, { confirm: 3 });
    expect([early.status, early.body.code]).toEqual([409, 'state']);
    await ok(lan, 'POST', `/${id}/preview`);
    for (const confirm of [undefined, 0, 2, 4, '3x', null]) {
      const reply = await call(lan, 'POST', `/${id}/apply`, { confirm });
      expect([reply.status, Object.keys(reply.body.fields ?? {})], String(confirm)).toEqual([422, ['confirm']]);
    }
    expect(await scalar(`SELECT count(*) AS n FROM preservation.bulk_change WHERE bulk_edit_id = $1`, id)).toBe(0);
    const applied = await ok(lan, 'POST', `/${id}/apply`, { confirm: '3' });
    expect(applied.state).toBe('applying');
    expect((await call(lan, 'POST', `/${id}/apply`, { confirm: 3 })).body.code).toBe('state');
    expect((await call(lan, 'POST', `/${id}/preview`)).body.code).toBe('state');
  });

  it('Áp đúng: chỉ các trường đã chọn đổi, tăng version và updated_at, có lịch sử biên mục và một audit mỗi lô', async () => {
    const ids = await records(a, 5, { publisher: 'NXB Cũ' });
    const [collection] = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, '{"vi":"Bộ thử"}') RETURNING id`, [a.id, `bt-${randomUUID().slice(0, 8)}`])).rows;
    const [author] = (await admin.query(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, role) VALUES ($1, $2, 1, 'Tác giả giữ nguyên', 'author') RETURNING instance_id`, [a.id, ids[0]])).rows;
    expect(author.instance_id).toBe(ids[0]);
    const before = await row(ids[0]!);
    const { id, detail, preview } = await run(ids, [
      { type: 'add_subject', label: 'Tin học' }, { type: 'set_collection', collectionId: collection.id }, { type: 'set_language', value: 'en' },
      { type: 'replace_text', field: 'publisher', find: 'Cũ', replace: 'Mới' }, { type: 'set_year', value: 2024 },
    ]);
    expect(preview.counts.changed).toBe(5);
    expect(detail).toMatchObject({ state: 'applied', total: 5, counts: { applied: 5, pending: 0, conflict: 0, error: 0 }, canUndo: true, createdBy: expect.any(String) });
    for (const record of ids) {
      expect(await row(record)).toMatchObject({ language: 'en', publisher: 'NXB Mới', subjects: ['Tin học'], collections: [collection.id], kind: 'book' });
    }
    const after = await row(ids[0]!);
    expect([after.version, after.updated_at > before.updated_at, after.title]).toEqual([before.version + 1, true, before.title]);
    expect((await admin.query(`SELECT display_name FROM catalog.contribution WHERE instance_id = $1`, [ids[0]])).rows).toEqual([{ display_name: 'Tác giả giữ nguyên' }]);
    expect(await scalar(`SELECT count(*) AS n FROM catalog.instance WHERE id = ANY($1) AND published_year = 2024`, ids)).toBe(5);
    // Lịch sử biên mục của từng biểu ghi (GET /v1/cataloging/records/:id/history).
    const history = await app.inject({ url: `/v1/cataloging/records/${ids[1]}/history`, headers: { host: a.host, authorization: `Bearer ${lan.token}` } });
    expect(history.json()[0]).toMatchObject({ action: 'catalog.instance.bulk_edit', detail: { bulkEditId: id, changes: { language: { from: 'vi', to: 'en' } } } });
    const batches = await audits(`bulk-edits/${id}`, 'bulk.edit.applied');
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ actor: lan.personId, detail: { bulkEditId: id, records: 5, applied: 5, operations: expect.any(Array) } });
  });

  it('Lô 200 biểu ghi một giao dịch, mỗi lô một audit', async () => {
    const ids = await records(a, 450);
    const id = await create(ids, [{ type: 'set_language', value: 'fr' }]);
    await ok(lan, 'POST', `/${id}/preview`);
    await ok(lan, 'POST', `/${id}/apply`, { confirm: 450 });
    expect(await drain(a)).toEqual([200, 200, 50, 1, 0]);
    const batches = await audits(`bulk-edits/${id}`, 'bulk.edit.applied');
    expect(batches.map(({ detail }) => detail.records)).toEqual([200, 200, 50]);
    expect((await ok(lan, 'GET', `/${id}`)).counts.applied).toBe(450);
    expect(await scalar(`SELECT count(*) AS n FROM catalog.instance WHERE id = ANY($1) AND language = 'fr'`, ids)).toBe(450);
  });

  it('Trên 1.000 biểu ghi phải nhắc OAI và xác nhận riêng', async () => {
    const ids = await records(a, 1001);
    const id = await create(ids, [{ type: 'set_language', value: 'de' }]);
    const preview = await ok(lan, 'POST', `/${id}/preview`);
    expect([preview.oaiWarning, preview.oaiWarningAt, preview.counts.changed]).toEqual([true, 1000, 1001]);
    const refused = await call(lan, 'POST', `/${id}/apply`, { confirm: 1001 });
    expect([refused.status, Object.keys(refused.body.fields)]).toEqual([422, ['acknowledgeOai']]);
    await ok(lan, 'POST', `/${id}/apply`, { confirm: 1001, acknowledgeOai: true });
    expect((await drain(a)).slice(0, 6)).toEqual([200, 200, 200, 200, 200, 1]);
    expect((await ok(lan, 'GET', `/${id}`)).counts.applied).toBe(1001);
  }, 60_000);

  it('Biểu ghi bị sửa giữa xem trước và áp dụng thì bỏ qua và báo xung đột, các biểu ghi khác vẫn áp', async () => {
    const ids = await records(a, 4);
    const id = await create(ids, [{ type: 'set_language', value: 'en' }]);
    await ok(lan, 'POST', `/${id}/preview`);
    // Người khác sửa tay biểu ghi thứ hai (PUT như màn hình biên mục), và một việc nền chạm updated_at của biểu ghi thứ ba.
    const current = (await app.inject({ url: `/v1/cataloging/records/${ids[1]}`, headers: { host: a.host, authorization: `Bearer ${lan.token}` } })).json();
    const saved = await app.inject({
      method: 'PUT', url: `/v1/cataloging/records/${ids[1]}`, headers: { host: a.host, authorization: `Bearer ${lan.token}` },
      payload: { version: current.version, form: { ...current.form, publisher: 'Sửa giữa chừng' } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    await admin.query(`UPDATE catalog.instance SET updated_at = updated_at + interval '1 second' WHERE id = $1`, [ids[2]]);
    await admin.query(`DELETE FROM catalog.instance WHERE id = $1`, [ids[3]]);
    await ok(lan, 'POST', `/${id}/apply`, { confirm: 4 });
    await drain(a);
    const detail = await ok(lan, 'GET', `/${id}`);
    expect(detail.state).toBe('applied');
    expect(detail.counts).toMatchObject({ applied: 1, conflict: 2 });
    expect(detail.counts.error + detail.counts.pending).toBe(0);
    expect(detail.problems.map((p: { id: string; state: string }) => [p.id, p.state]).sort()).toEqual([[ids[1], 'conflict'], [ids[2], 'conflict']].sort());
    expect(await row(ids[0]!)).toMatchObject({ language: 'en' });
    expect(await row(ids[1]!)).toMatchObject({ language: 'vi', publisher: 'Sửa giữa chừng' }); // không đè
    expect(await row(ids[2]!)).toMatchObject({ language: 'vi' });
  });

  it('Một biểu ghi hỏng giữa chừng không chặn cả lô, được ghi là lỗi kèm lý do', async () => {
    const ids = await records(a, 3, { publisher: 'a' });
    const id = await create(ids, [{ type: 'replace_text', field: 'publisher', find: 'a', replace: 'x'.repeat(100) }]);
    expect((await ok(lan, 'POST', `/${id}/preview`)).counts.changed).toBe(3);
    // Sửa thẳng vào CSDL không đổi updated_at, nên không phải xung đột: chữ thay xong mới dài quá giới hạn.
    await admin.query(`UPDATE catalog.instance SET publisher = repeat('a', 250) WHERE id = $1`, [ids[0]]);
    await ok(lan, 'POST', `/${id}/apply`, { confirm: 3 });
    await drain(a);
    const detail = await ok(lan, 'GET', `/${id}`);
    expect(detail).toMatchObject({ state: 'applied', counts: { applied: 2, error: 1 } });
    expect(detail.problems).toMatchObject([{ id: ids[0], state: 'error', message: expect.stringContaining('dài quá 300') }]);
    expect(await row(ids[1]!)).toMatchObject({ publisher: 'x'.repeat(100) });
    expect((await audits(`bulk-edits/${id}`, 'bulk.edit.applied'))[0]).toMatchObject({ detail: { applied: 2, error: 1 } });
  });
});

describe('Hoàn tác', () => {
  it('Trả đúng trước, ghi audit và lịch sử, và bản ghi có datestamp mới', async () => {
    const ids = await records(a, 3, { publisher: 'NXB Gốc' });
    const [collection] = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, '{"vi":"Bộ hoàn tác"}') RETURNING id`, [a.id, `ht-${randomUUID().slice(0, 8)}`])).rows;
    const [old] = (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, '{"vi":"Bộ cũ"}') RETURNING id`, [a.id, `cu-${randomUUID().slice(0, 8)}`])).rows;
    await admin.query(`INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) SELECT $1, id, $3 FROM catalog.instance WHERE id = ANY($2)`, [a.id, ids, old.id]);
    const originals = await Promise.all(ids.map(row));
    const { id, detail } = await run(ids, [{ type: 'set_publisher', value: 'NXB Mới' }, { type: 'add_subject', label: 'Đề mục hoàn tác' }, { type: 'set_collection', collectionId: collection.id }, { type: 'set_language', value: 'en' }]);
    expect(detail.counts.applied).toBe(3);
    const undone = await ok(lan, 'POST', `/${id}/undo`);
    expect([undone.state, undone.canUndo]).toEqual(['undoing', false]);
    expect((await call(lan, 'POST', `/${id}/undo`)).body.code).toBe('state');
    expect(await drain(a)).toEqual([3, 1, 0]);
    const final = await ok(lan, 'GET', `/${id}`);
    expect([final.state, final.counts.undone, final.counts.undo_conflict, final.canUndo]).toEqual(['undone', 3, 0, false]);
    for (const [at, record] of ids.entries()) {
      const now = await row(record);
      const was = originals[at];
      expect({ language: now.language, publisher: now.publisher, subjects: now.subjects, collections: now.collections })
        .toEqual({ language: was.language, publisher: was.publisher, subjects: was.subjects, collections: was.collections });
      expect(now.version).toBe(was.version + 2); // một lần áp, một lần hoàn tác
      expect(now.updated_at > was.updated_at).toBe(true);
    }
    expect(await audits(`bulk-edits/${id}`, 'bulk.edit.undo_batch')).toHaveLength(1);
    expect(await audits(ids[0]!, 'catalog.instance.bulk_undo')).toHaveLength(1);
    expect((await call(lan, 'POST', `/${id}/undo`)).body.code).toBe('state');
  });

  it('Biểu ghi đã bị sửa tiếp thì liệt kê, không đè; sửa trường khác thì vẫn hoàn tác được', async () => {
    const ids = await records(a, 4, { publisher: 'NXB' });
    const { id } = await run(ids, [{ type: 'set_language', value: 'en' }]);
    await admin.query(`UPDATE catalog.instance SET language = 'ja', updated_at = now() WHERE id = $1`, [ids[0]]); // sửa đúng trường đã đổi
    await admin.query(`UPDATE catalog.instance SET publisher = 'Đổi khác', updated_at = now() WHERE id = $1`, [ids[1]]); // sửa trường khác
    await admin.query(`DELETE FROM catalog.instance WHERE id = $1`, [ids[3]]);
    await ok(lan, 'POST', `/${id}/undo`);
    await drain(a);
    const detail = await ok(lan, 'GET', `/${id}`);
    expect(detail.counts).toMatchObject({ undone: 2, undo_conflict: 1 });
    expect(detail.problems).toMatchObject([{ id: ids[0], state: 'undo_conflict', message: expect.stringContaining('sửa tiếp') }]);
    expect(await row(ids[0]!)).toMatchObject({ language: 'ja' });
    expect(await row(ids[1]!)).toMatchObject({ language: 'vi', publisher: 'Đổi khác' });
    expect(await row(ids[2]!)).toMatchObject({ language: 'vi' });
  });

  it('Chỉ hoàn tác lượt gần nhất của mỗi biểu ghi', async () => {
    const ids = await records(a, 2);
    const first = await run(ids, [{ type: 'set_language', value: 'en' }]);
    const second = await run([ids[0]!], [{ type: 'set_publisher', value: 'Lượt hai' }]);
    await ok(lan, 'POST', `/${first.id}/undo`);
    await drain(a);
    const detail = await ok(lan, 'GET', `/${first.id}`);
    expect(detail.counts).toMatchObject({ undone: 1, undo_conflict: 1 });
    expect(detail.problems[0]).toMatchObject({ id: ids[0], message: expect.stringContaining('lượt sửa hàng loạt khác') });
    expect(await row(ids[0]!)).toMatchObject({ language: 'en', publisher: 'Lượt hai' });
    expect(await row(ids[1]!)).toMatchObject({ language: 'vi' });
    // Hoàn tác lượt hai trước, rồi lượt một thì được.
    await ok(lan, 'POST', `/${second.id}/undo`);
    await drain(a);
    expect(await row(ids[0]!)).toMatchObject({ language: 'en', publisher: null });
  });

  it('Quá 30 ngày thì không hoàn tác được; lượt chưa xong thì chưa hoàn tác được', async () => {
    const ids = await records(a, 1);
    const { id } = await run(ids, [{ type: 'set_language', value: 'en' }]);
    await admin.query(`UPDATE preservation.bulk_edit SET finished_at = now() - interval '31 days' WHERE id = $1`, [id]);
    const late = await call(lan, 'POST', `/${id}/undo`);
    expect([late.status, late.body.code]).toEqual([409, 'expired']);
    expect((await ok(lan, 'GET', `/${id}`)).canUndo).toBe(false);
    await admin.query(`UPDATE preservation.bulk_edit SET finished_at = now() - interval '29 days' WHERE id = $1`, [id]);
    expect((await ok(lan, 'GET', `/${id}`)).canUndo).toBe(true);
    const draft = await create(ids, [{ type: 'set_language', value: 'de' }]);
    expect((await call(lan, 'POST', `/${draft}/undo`)).body.code).toBe('state');
  });
});

describe('OAI-PMH và DSpace', () => {
  it('Biểu ghi công khai bị sửa có datestamp OAI mới; bản nháp không lộ ra; LMS vẫn đọc được', async () => {
    const [id] = await records(a, 1);
    const [draft] = await records(a, 1, { visibility: 'staff' });
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [a.id, id, `${prefix}/oai1`]);
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [a.id, draft, `${prefix}/oai2`]);
    // Thêm định danh tự chạm updated_at (trigger của discovery), nên đặt lại ngày sau khi xong.
    await admin.query(`UPDATE catalog.instance SET updated_at = '2026-03-01T10:00:00Z' WHERE id = ANY($1)`, [[id, draft]]);
    const oai = async (query: string) => (await app.inject({ url: `/server/oai/request?${query}`, headers: { host: `kho.${a.host}` } })).body;
    const stamp = async () => /<identifier>oai:[^<]*\/oai1<\/identifier><datestamp>([^<]+)</.exec(await oai(`verb=ListRecords&metadataPrefix=oai_dc&from=2026-01-01`))?.[1];
    expect(await stamp()).toBe('2026-03-01T10:00:00Z');
    const since = new Date(Date.now() - 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    expect(await oai(`verb=ListRecords&metadataPrefix=oai_dc&from=${since}`)).toContain('noRecordsMatch');
    await run([id!, draft!], [{ type: 'add_subject', label: 'Đề mục OAI' }]);
    const stamped = await stamp();
    expect(stamped! > '2026-03-02').toBe(true);
    const fresh = await oai(`verb=ListRecords&metadataPrefix=oai_dc&from=${since}`);
    expect(fresh).toContain('oai1');
    expect(fresh).toContain('<dc:subject>Đề mục OAI</dc:subject>');
    expect(fresh).not.toContain('oai2'); // bản nháp vẫn không lộ
    expect((await app.inject({ url: `/v1/instances/${id}`, headers: { host: a.host } })).statusCode).toBe(200);
  });
});
