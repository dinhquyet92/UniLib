import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

// Tên chuẩn, gộp và hoàn tác (docs/dac-ta/ill-nhan-authority.md, mục 3.3), với PostgreSQL thật.
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
interface User { readonly school: School; readonly token: string; readonly id: string }

const PREFIX = '20.500.66666';
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let boss: User; // quản lý tên kiểm soát, kiêm biên mục
let lan: User; // biên mục toàn trường
let branch: User; // biên mục một cơ sở
let other: User; // trường B

async function makeUser(school: School, client: string, grants: { role: string; library?: string }[]): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query('INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id', [school.id, sub, `Người ${sub.slice(0, 4)}`]);
  for (const { role, library } of grants) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, library ?? null]);
  }
  return { school, token: await idp.accessToken(sub, client), id: rows[0].id };
}
async function call(user: User, method: Method, path: string, body?: object) {
  const reply = await app.inject({ method, url: `/v1/${path}`, headers: { host: user.school.host, authorization: `Bearer ${user.token}` }, ...(body && { payload: body }) });
  return { status: reply.statusCode, body: reply.json(), text: reply.body };
}
const ok = async (user: User, method: Method, path: string, body?: object) => {
  const reply = await call(user, method, path, body);
  expect(reply.status, `${method} ${path}: ${reply.text}`).toBeLessThan(300);
  return reply.body;
};

const one = async (text: string, values: unknown[]) => (await admin.query(text, values)).rows[0];
interface Extra { kind?: string; variants?: string[]; uri?: string; person?: string; school?: School }
const authority = async (label: string, { kind = 'subject', variants = [], uri, person, school = a }: Extra = {}): Promise<string> =>
  (await one('INSERT INTO catalog.authority (tenant_id, kind, label, variants, uri, person_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [school.id, kind, label, variants, uri ?? null, person ?? null])).id;
let handle = 0;
async function record(title: string, { visibility = 'public', subjects = [], people = [] }: { visibility?: string; subjects?: string[]; people?: [string, string | null][] } = {}): Promise<string> {
  const { id } = await one(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at, updated_at) VALUES ($1, 'book', $2, $3, CASE WHEN $3 <> 'staff' THEN now() END, '2026-01-01') RETURNING id`, [a.id, title, visibility]);
  if (visibility !== 'staff') await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [a.id, id, `${PREFIX}/${++handle}`]);
  for (const subject of subjects) await admin.query('INSERT INTO catalog.instance_subject VALUES ($1, $2, $3)', [a.id, id, subject]);
  for (const [i, [name, link]] of people.entries()) {
    await admin.query('INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, authority_id) VALUES ($1, $2, $3, $4, $5)', [a.id, id, i, name, link]);
  }
  return id;
}

/** Mọi dữ liệu mà gộp có thể chạm tới, trừ mốc thời gian, số phiên bản và nhật ký gộp. */
async function everything(): Promise<Record<string, string[]>> {
  const rows = async (text: string) => (await admin.query(text, [a.id])).rows.map((row) => JSON.stringify(row.x));
  return {
    authority: await rows('SELECT to_jsonb(t) AS x FROM catalog.authority t WHERE tenant_id = $1 ORDER BY id'),
    ext: await rows(`SELECT to_jsonb(t) - '{updated_at,updated_by}'::text[] AS x FROM catalog.authority_ext t WHERE tenant_id = $1 ORDER BY authority_id`),
    ref: await rows('SELECT to_jsonb(t) AS x FROM catalog.authority_ref t WHERE tenant_id = $1 ORDER BY from_id, to_id'),
    contribution: await rows('SELECT to_jsonb(t) AS x FROM catalog.contribution t WHERE tenant_id = $1 ORDER BY instance_id, position'),
    subject: await rows('SELECT to_jsonb(t) AS x FROM catalog.instance_subject t WHERE tenant_id = $1 ORDER BY instance_id, authority_id'),
    instance: await rows(`SELECT to_jsonb(t) - '{updated_at,version}'::text[] AS x FROM catalog.instance t WHERE tenant_id = $1 ORDER BY id`),
  };
}
const preview = (fromId: string, intoId: string) => ok(boss, 'POST', 'authority/merge/preview', { fromId, intoId });
const merge = async (fromId: string, intoId: string): Promise<string> => {
  const { previewToken } = await preview(fromId, intoId);
  return (await ok(boss, 'POST', 'authority/merge', { fromId, intoId, previewToken })).mergeId;
};
const undo = (id: string) => ok(boss, 'POST', `authority/merges/${id}/undo`);
const subjectsOf = async (instance: string): Promise<string[]> =>
  (await admin.query('SELECT authority_id FROM catalog.instance_subject WHERE instance_id = $1 ORDER BY 1', [instance])).rows.map((row) => row.authority_id);
const linksOf = async (instance: string): Promise<(string | null)[]> =>
  (await admin.query('SELECT authority_id FROM catalog.contribution WHERE instance_id = $1 ORDER BY position', [instance])).rows.map((row) => row.authority_id);
const versionOf = async (instance: string): Promise<number> => (await one('SELECT version FROM catalog.instance WHERE id = $1', [instance])).version;
const events = async (instance: string): Promise<number> =>
  (await one(`SELECT count(*)::int AS n FROM platform.outbox WHERE type = 'vn.edu.unilib.instance.updated.v1' AND subject = $1`, [`instances/${instance}`])).n;
const oai = async (query: string) => (await app.inject({ url: `/server/oai/request?${query}`, headers: { host: `kho.${a.host}` } })).body;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'aua'), await createSchool(admin, 'aub')];
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [a.id, PREFIX]);
  await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, [a.id, `kho.${a.host}`]);
  const library = (await one('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).id;
  boss = await makeUser(a, 'a-admin', [{ role: 'authority_manager' }, { role: 'cataloger' }]);
  lan = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
  branch = await makeUser(a, 'a-admin', [{ role: 'cataloger', library }]);
  other = await makeUser(b, 'b-admin', [{ role: 'authority_manager' }, { role: 'cataloger' }]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Tạo, sửa, tìm tên chuẩn', () => {
  it('Quyền: người không có vai trò bị chặn; biên mục viên không gộp, hoàn tác, xoá được', async () => {
    const reader = await makeUser(a, 'a-admin', [{ role: 'circulation_desk' }]);
    const id = randomUUID();
    const managerOnly: [Method, string][] = [['GET', 'authority/duplicates?kind=subject'], ['POST', 'authority/merge/preview'], ['POST', 'authority/merge'], ['GET', 'authority/merges'], ['POST', `authority/merges/${id}/undo`], ['DELETE', `authority/${id}`]];
    const shared: [Method, string][] = [['GET', 'authority'], ['GET', 'authority/search?q=x'], ['POST', 'authority'], ['GET', `authority/${id}`], ['PUT', `authority/${id}`], ['GET', `authority/${id}/history`], ['GET', `authority/${id}/records`], ['POST', `authority/${id}/refs`], ['DELETE', `authority/${id}/refs/${id}`]];
    for (const [method, path] of [...managerOnly, ...shared]) expect((await call(reader, method, path)).status, path).toBe(403);
    for (const [method, path] of managerOnly) expect((await call(lan, method, path)).status, path).toBe(403);
    for (const [method, path] of shared) expect((await call(lan, method, path)).status, path).not.toBe(403);
    // Tên dùng chung cả trường: biên mục viên của một cơ sở thêm được, không sửa được.
    const made = await ok(branch, 'POST', 'authority', { kind: 'person', label: 'Tên từ cơ sở' });
    expect((await call(branch, 'PUT', `authority/${made.id}`, { label: 'Đổi' })).status).toBe(403);
  });

  it('Tạo rồi sửa; hai người sửa cùng lúc thì người sau được báo', async () => {
    const made = await ok(lan, 'POST', 'authority', { kind: 'person', label: '  Nguyễn  Du ', variants: ['Tố Như', 'Tố Như', 'Nguyễn Du'], uri: 'https://viaf.example/1', note: 'Dòng 1\r\nDòng 2', personCode: 'SV1' });
    expect(made).toMatchObject({ kind: 'person', label: 'Nguyễn Du', variants: ['Tố Như'], uri: 'https://viaf.example/1', note: 'Dòng 1\nDòng 2', personCode: 'SV1', refs: [], records: 0 });
    expect(JSON.stringify(made)).not.toContain(a.slug); // không trả họ tên người trong trường
    const next = await ok(lan, 'PUT', `authority/${made.id}`, { ...made, variants: ['Tố Như', 'Thanh Hiên'] });
    expect(next.variants).toEqual(['Tố Như', 'Thanh Hiên']);
    const late = await call(lan, 'PUT', `authority/${made.id}`, { ...made, label: 'Khác' });
    expect([late.status, late.body.code]).toEqual([409, 'conflict']);
    const history = await ok(lan, 'GET', `authority/${made.id}/history`);
    expect(history.map((row: { action: string }) => row.action)).toEqual(['catalog.authority.update', 'catalog.authority.create']);
    expect(history[0].detail.changes).toEqual({ variants: { from: ['Tố Như'], to: ['Tố Như', 'Thanh Hiên'] } });
  });

  it('Nhập sai bị chỉ đúng mục; trùng uri, trùng đề mục, trùng tên người được báo kèm nơi đang giữ', async () => {
    const wrong = await call(lan, 'POST', 'authority', { kind: 'x', label: '', uri: 'javascript:alert(1)', variants: 'a', personCode: 7 });
    expect(wrong.status).toBe(422);
    expect(Object.keys(wrong.body.fields).sort()).toEqual(['kind', 'label', 'personCode', 'uri', 'variants']);
    expect((await call(lan, 'POST', 'authority', { kind: 'person', label: 'X Y', personCode: 'KHONG-CO' })).body.fields.personCode).toBeTruthy();
    const held = await authority('Đề mục giữ uri', { uri: 'https://id.example/giu' });
    const taken = await call(lan, 'POST', 'authority', { kind: 'subject', label: 'Khác hẳn', uri: 'https://id.example/giu' });
    expect([taken.status, taken.body.code, taken.body.holder.id]).toEqual([409, 'uri_taken', held]);
    const same = await call(lan, 'POST', 'authority', { kind: 'subject', label: 'Đề mục giữ uri', acceptDuplicates: true });
    expect([same.status, same.body.code]).toEqual([409, 'duplicate']);
    await ok(lan, 'POST', 'authority', { kind: 'person', label: 'Trần Trùng Tên' });
    const asked = await call(lan, 'POST', 'authority', { kind: 'person', label: 'tran trung ten' });
    expect([asked.status, asked.body.code, asked.body.existing.length]).toEqual([409, 'duplicate', 1]);
    await ok(lan, 'POST', 'authority', { kind: 'person', label: 'tran trung ten', acceptDuplicates: true });
    const groups = (await ok(boss, 'GET', 'authority/duplicates?kind=person')).groups;
    expect(groups.find((group: { key: string }) => group.key === 'tran trung ten').authorities).toHaveLength(2);
  });

  it('Tìm theo tên chuẩn lẫn tên khác, không dấu; danh sách có số tài liệu', async () => {
    const id = await authority('Hồ Biểu Chánh', { kind: 'person', variants: ['Hồ Văn Trung'] });
    await record('Ngọn cỏ gió đùa', { people: [['Hồ Biểu Chánh', id], ['Hồ Văn Trung', id]] });
    const found = await ok(lan, 'GET', `authority/search?kind=person,organization&q=${encodeURIComponent('ho van trung')}`);
    expect(found).toEqual([expect.objectContaining({ id, exact: true })]);
    expect(await ok(lan, 'GET', 'authority/search?kind=subject&q=ho+van+trung')).toEqual([]);
    expect((await ok(lan, 'GET', 'authority/search?q=van+trung'))[0].exact).toBe(false);
    const list = await ok(lan, 'GET', 'authority?kind=person&q=bieu+chanh');
    expect(list).toMatchObject({ total: 1, authorities: [{ id, records: 1 }] });
    expect((await ok(lan, 'GET', `authority/${id}/records`)).records).toEqual([expect.objectContaining({ title: 'Ngọn cỏ gió đùa', names: ['Hồ Biểu Chánh', 'Hồ Văn Trung'] })]);
    expect((await ok(lan, 'GET', `authority?q=${encodeURIComponent('%')}`)).total).toBe(0);
    for (const query of ['kind=x', 'page=0', `q=${'x'.repeat(201)}`]) expect((await call(lan, 'GET', `authority?${query}`)).status).toBe(400);
  });

  it('Tham chiếu ghi đủ hai chiều, đổi và bỏ được', async () => {
    const [wide, narrow, person] = [await authority('Toán học'), await authority('Đại số tuyến tính'), await authority('Người lẻ', { kind: 'person' })];
    expect((await ok(lan, 'POST', `authority/${wide}/refs`, { toId: narrow, kind: 'narrower' })).refs).toEqual([expect.objectContaining({ id: narrow, kind: 'narrower' })]);
    expect((await ok(lan, 'GET', `authority/${narrow}`)).refs).toEqual([expect.objectContaining({ id: wide, kind: 'broader' })]);
    await ok(lan, 'POST', `authority/${narrow}/refs`, { toId: wide, kind: 'see_also' });
    expect((await ok(lan, 'GET', `authority/${wide}`)).refs).toEqual([expect.objectContaining({ id: narrow, kind: 'see_also' })]);
    for (const body of [{ toId: wide, kind: 'see_also' }, { toId: narrow, kind: 'x' }, { toId: person, kind: 'see_also' }, { toId: randomUUID(), kind: 'see_also' }]) {
      expect((await call(lan, 'POST', `authority/${wide}/refs`, body)).status).toBe(422);
    }
    expect((await ok(lan, 'DELETE', `authority/${wide}/refs/${narrow}`)).refs).toEqual([]);
    expect((await ok(lan, 'GET', `authority/${narrow}`)).refs).toEqual([]);
    expect((await call(lan, 'DELETE', `authority/${wide}/refs/${narrow}`)).status).toBe(404);
  });

  it('Sửa tên đề mục: biểu ghi công khai được báo là đã đổi; chỉ sửa ghi chú thì không', async () => {
    const id = await authority('Vat ly');
    const [shown, draft] = [await record('Cơ học', { subjects: [id] }), await record('Nháp', { visibility: 'staff', subjects: [id] })];
    const before = await versionOf(shown);
    const noted = await ok(lan, 'PUT', `authority/${id}`, { label: 'Vat ly', note: 'x', updatedAt: null });
    expect([await versionOf(shown), await events(shown)]).toEqual([before, 0]);
    await ok(lan, 'PUT', `authority/${id}`, { ...noted, label: 'Vật lý' });
    expect([await versionOf(shown), await events(shown), await events(draft)]).toEqual([before + 1, 1, 0]);
  });

  it('Chỉ xoá được tên chưa ai dùng', async () => {
    const used = await authority('Đang dùng');
    await record('Sách dùng đề mục', { subjects: [used] });
    expect((await call(boss, 'DELETE', `authority/${used}`)).body.code).toBe('in_use');
    const free = await authority('Không dùng');
    await ok(boss, 'DELETE', `authority/${free}`);
    expect((await call(boss, 'GET', `authority/${free}`)).status).toBe(404);
  });

  it('Trường B không thấy, không sửa, không gộp được tên của trường A', async () => {
    const [x, y] = [await authority('Riêng của A 1'), await authority('Riêng của A 2')];
    const mine = await authority('Của B', { school: b });
    const before = await everything();
    expect((await ok(other, 'GET', 'authority?q=rieng')).total).toBe(0);
    expect(await ok(other, 'GET', 'authority/search?q=rieng')).toEqual([]);
    for (const [method, path] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['GET', '/history'], ['GET', '/records']] as const) {
      expect((await call(other, method, `authority/${x}${path}`, method === 'PUT' ? { label: 'z' } : undefined)).status).toBe(404);
    }
    for (const pair of [{ fromId: x, intoId: y }, { fromId: mine, intoId: y }, { fromId: x, intoId: mine }]) expect((await call(other, 'POST', 'authority/merge/preview', pair)).status).toBe(404);
    const { previewToken } = await preview(x, y);
    expect((await call(other, 'POST', 'authority/merge', { fromId: x, intoId: y, previewToken })).status).toBe(409);
    const id = await merge(x, y);
    expect((await call(other, 'POST', `authority/merges/${id}/undo`)).status).toBe(404);
    expect((await ok(other, 'GET', 'authority/merges')).merges).toEqual([]);
    await undo(id);
    expect(await everything()).toEqual(before);
  });
});

describe('Gộp và hoàn tác', () => {
  it('Đề mục: xem trước không ghi gì, gộp đúng số đã báo, hoàn tác trả lại đúng như cũ', async () => {
    const related = await authority('Hình học');
    const [from, into] = [await authority('Dai so', { variants: ['Algebra', 'Đại số học'], uri: 'https://id.example/dai-so' }), await authority('Đại số', { variants: ['Algebra'], uri: 'https://id.example/dai-so-2' })];
    await admin.query(`INSERT INTO catalog.authority_ext (tenant_id, authority_id, source, source_ref, same_as, note, scope_note, marc) VALUES ($1, $2, 'lcsh', 'sh1', '{https://id.example/cu}', 'ghi chú', 'phạm vi', '{"leader":"x"}')`, [a.id, from]);
    await admin.query(`INSERT INTO catalog.authority_ref (tenant_id, from_id, to_id, kind) VALUES ($1, $2, $3, 'broader'), ($1, $3, $2, 'narrower'), ($1, $2, $4, 'see_also'), ($1, $4, $2, 'see_also')`, [a.id, from, related, into]);
    const only = await record('Chỉ có đề mục cũ', { subjects: [from], people: [['Tác giả một', null]] });
    const both = await record('Có cả hai', { subjects: [from, into] });
    const draft = await record('Nháp có đề mục cũ', { subjects: [from], visibility: 'staff' });
    const gone = await record('Đã gỡ', { subjects: [from], visibility: 'withdrawn' });
    const target = await record('Chỉ có đề mục đích', { subjects: [into] });
    const before = await everything();

    const seen = await preview(from, into);
    expect(seen.counts).toEqual({ contributions: 0, subjects: 4, alreadyLinked: 1, instances: 4, publicInstances: 2 });
    expect(seen.samples.map(({ title }: { title: string }) => title).sort()).toEqual(['Chỉ có đề mục cũ', 'Có cả hai', 'Nháp có đề mục cũ', 'Đã gỡ']);
    expect(seen.effects[0]).toBe('dc.subject đổi từ “Dai so” sang “Đại số” trên 2 tài liệu đang công khai.');
    expect(seen.gains).toEqual({ variants: ['Dai so', 'Đại số học'], sameAs: ['https://id.example/dai-so', 'https://id.example/cu'] });
    expect(await everything()).toEqual(before);
    expect((await admin.query('SELECT 1 FROM catalog.authority_merge WHERE from_id = $1', [from])).rowCount).toBe(0);

    const { mergeId, counts } = await ok(boss, 'POST', 'authority/merge', { fromId: from, intoId: into, previewToken: seen.previewToken });
    expect(counts).toEqual(seen.counts);
    expect((await call(boss, 'GET', `authority/${from}`)).status).toBe(404);
    expect(await ok(boss, 'GET', `authority/${into}`)).toMatchObject({
      variants: ['Algebra', 'Dai so', 'Đại số học'], uri: 'https://id.example/dai-so-2', sameAs: ['https://id.example/dai-so', 'https://id.example/cu'],
      refs: [expect.objectContaining({ id: related, kind: 'broader' })], records: 5,
    });
    for (const id of [only, both, draft, gone]) expect([await subjectsOf(id), await versionOf(id)]).toEqual([[into], 2]);
    expect(await versionOf(target)).toBe(1);
    expect([await events(only), await events(both), await events(draft), await events(gone)]).toEqual([1, 1, 0, 0]);
    const audited = await one(`SELECT detail FROM platform.audit_log WHERE tenant_id = $1 AND action = 'catalog.authority.merge' AND detail->>'mergeId' = $2`, [a.id, mergeId]);
    expect(audited.detail).toMatchObject({ from: { id: from, label: 'Dai so' }, into: { id: into, label: 'Đại số' } });
    // uri của tên đã gộp vẫn có chủ.
    expect((await call(boss, 'POST', 'authority', { kind: 'subject', label: 'Mới tinh', uri: 'https://id.example/dai-so' })).body.holder.id).toBe(into);

    const listed = (await ok(boss, 'GET', 'authority/merges')).merges.find((row: { id: string }) => row.id === mergeId);
    expect(listed).toMatchObject({ fromLabel: 'Dai so', intoLabel: 'Đại số', state: 'applied', undoable: true });
    expect(await undo(mergeId)).toEqual({ authorityId: from, restored: 4, skipped: 0 });
    expect(await everything()).toEqual(before);
    expect([await versionOf(only), await events(only)]).toEqual([3, 2]);
    expect((await call(boss, 'POST', `authority/merges/${mergeId}/undo`)).body.code).toBe('already_undone');
  });

  it('Tác giả: tên ghi trên tài liệu không đổi, liên kết người trong trường đi theo, hoàn tác đúng như cũ', async () => {
    const person = (await one('INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, $2, $2) RETURNING id', [a.id, 'GV-GOP'])).id;
    const [from, into] = [await authority('Lê V. Gộp', { kind: 'person', person }), await authority('Lê Văn Gộp', { kind: 'person' })];
    const mixed = await record('Hai người một sách', { people: [['L.V. Gộp', from], ['Người khác', null], ['Lê Văn Gộp', into]] });
    const before = await everything();
    const seen = await preview(from, into);
    expect(seen.effects.join(' ')).toContain('dc.contributor.author) không đổi');
    const { mergeId } = await ok(boss, 'POST', 'authority/merge', { fromId: from, intoId: into, previewToken: seen.previewToken });
    expect(await linksOf(mixed)).toEqual([into, null, into]);
    expect((await ok(boss, 'GET', `authority/${into}`)).personCode).toBe('GV-GOP');
    const names = await admin.query('SELECT display_name FROM catalog.contribution WHERE instance_id = $1 ORDER BY position', [mixed]);
    expect(names.rows.map((row) => row.display_name)).toEqual(['L.V. Gộp', 'Người khác', 'Lê Văn Gộp']);
    // Duyệt kho: mỗi cách ghi tên một dòng (repo-chuan-duyet-kho.md, mục 2), nhưng mọi dòng mang tên chuẩn và dẫn về cùng một trang.
    const browse = async (path: string) => (await app.inject({ url: `/v1/browse/${path}`, headers: { host: a.host } })).json();
    const entries = (await browse('authors?limit=100')).items.filter(({ key }: { key: string }) => key === `a:${into}` || key === `a:${from}`);
    expect(new Set(entries.map((entry: object) => JSON.stringify(entry)))).toEqual(new Set([JSON.stringify({ key: `a:${into}`, label: 'Lê Văn Gộp', count: 1 })]));
    expect(JSON.stringify(await browse(`authors/${encodeURIComponent(`a:${into}`)}/items`))).toContain('Hai người một sách');
    expect(JSON.stringify(await browse(`authors/${encodeURIComponent(`a:${from}`)}/items`))).not.toContain('Hai người một sách');
    await undo(mergeId);
    expect(await everything()).toEqual(before);
  });

  it('OAI-PMH from= lấy lại đúng những tài liệu công khai bị đổi; dc.creator không đổi, dc.subject đổi', async () => {
    const [from, into, author] = [await authority('Oai cu'), await authority('Oai chuẩn'), await authority('Tác giả OAI', { kind: 'person' })];
    const doc = await record('Tài liệu OAI', { subjects: [from], people: [['T. Giả', author]] });
    await record('Không liên quan');
    const token = async (id: string) => (await one(`SELECT value FROM catalog.identifier WHERE instance_id = $1 AND scheme = 'handle'`, [id])).value;
    const get = async () => oai(`verb=GetRecord&metadataPrefix=oai_dc&identifier=oai:${a.host}:${await token(doc)}`);
    // Trigger lập chỉ mục cũng đặt updated_at: đưa mốc về quá khứ để thấy đúng tác động của lần gộp.
    await admin.query(`SET session_replication_role = replica; UPDATE catalog.instance SET updated_at = '2026-01-02' WHERE tenant_id = '${a.id}'; SET session_replication_role = origin`);
    const since = new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z/, 'Z');
    const list = () => oai(`verb=ListRecords&metadataPrefix=oai_dc&from=${since}`);
    expect(await list()).not.toContain('Tài liệu OAI');
    const first = await get();
    const id = await merge(from, into);
    const after = await list();
    expect(after).toContain('Tài liệu OAI');
    expect(after).not.toContain('Không liên quan');
    const second = await get();
    const creators = (text: string) => text.match(/<dc:creator>[^<]*/g);
    expect(creators(first)).toEqual(['<dc:creator>T. Giả']);
    expect(creators(second)).toEqual(creators(first));
    expect([first.includes('Oai cu'), second.includes('Oai cu'), second.includes('Oai chuẩn')]).toEqual([true, false, true]);
    // Gộp cả tác giả: dc.creator vẫn nguyên.
    const target = await authority('Tác Giả Chuẩn OAI', { kind: 'person' });
    await merge(author, target);
    expect(creators(await get())).toEqual(creators(first));
    await undo(id);
    expect(await get()).toContain('Oai cu');
  });

  it('Nhiều lần gộp vào một nơi, hoàn tác theo mọi thứ tự đều về đúng ban đầu', async () => {
    const into = await authority('Đích chung', { variants: ['Có sẵn'] });
    const far = await authority('Nơi khác');
    // Các tên cố ý trùng biến thể, trùng tham chiếu và cùng nằm ở một tài liệu.
    const sources = [
      await authority('Nguồn một', { variants: ['Trùng', 'Có sẵn', 'Riêng 1'], uri: 'https://id.example/n1' }),
      await authority('Nguồn hai', { variants: ['Trùng', 'Nguồn một'] }),
      await authority('Nguồn ba', { variants: ['Nguồn hai', 'Riêng 3'], uri: 'https://id.example/n3' }),
    ];
    for (const id of sources) await admin.query(`INSERT INTO catalog.authority_ref (tenant_id, from_id, to_id, kind) VALUES ($1, $2, $3, 'see_also'), ($1, $3, $2, 'see_also')`, [a.id, id, far]);
    for (let mask = 1; mask < 16; mask++) await record(`Tổ hợp ${mask}`, { subjects: [...sources, into].filter((_, i) => mask & (1 << i)) });
    const before = await everything();
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const order of orders) {
      const ids: string[] = [];
      for (const source of sources) ids.push(await merge(source, into));
      expect((await ok(boss, 'GET', `authority/${into}`)).variants).toEqual(['Có sẵn', 'Nguồn một', 'Trùng', 'Riêng 1', 'Nguồn hai', 'Nguồn ba', 'Riêng 3']);
      for (const at of order) expect((await undo(ids[at]!)).skipped).toBe(0);
      expect(await everything(), `thứ tự ${order.join(', ')}`).toEqual(before);
    }
  });

  it('Gộp nối tiếp: phải hoàn tác lần sau trước, rồi lần trước vẫn hoàn tác được', async () => {
    const [x, y, z] = [await authority('Nối tiếp X'), await authority('Nối tiếp Y'), await authority('Nối tiếp Z')];
    await record('Sách X', { subjects: [x] });
    await record('Sách XY', { subjects: [x, y] });
    await record('Sách YZ', { subjects: [y, z] });
    const before = await everything();
    const [first, second] = [await merge(x, y), await merge(y, z)];
    const refused = await call(boss, 'POST', `authority/merges/${first}/undo`);
    expect([refused.status, refused.body.code]).toEqual([409, 'merged_again']);
    expect(refused.body.message).toContain('Nối tiếp Z');
    await undo(second);
    await undo(first);
    expect(await everything()).toEqual(before);
  });

  it('Sửa tay sau khi gộp: hoàn tác để nguyên phần đã sửa và báo số dòng bỏ qua', async () => {
    const [from, into, third] = [await authority('Tay cũ', { kind: 'person' }), await authority('Tay chuẩn', { kind: 'person' }), await authority('Tay thứ ba', { kind: 'person' })];
    const kept = await record('Không ai sửa', { people: [['Tay cũ', from]] });
    const swapped = await record('Đổi chỗ hai người', { people: [['Tay cũ', from], ['Tay chuẩn', into]] });
    const relinked = await record('Đã nối sang người khác', { people: [['Tay cũ', from]] });
    const removed = await record('Biểu ghi sẽ bị xoá', { visibility: 'staff', people: [['Tay cũ', from]] });
    const id = await merge(from, into);
    await admin.query(`UPDATE catalog.contribution SET display_name = CASE position WHEN 0 THEN 'Tay chuẩn' ELSE 'Tay cũ' END WHERE instance_id = $1`, [swapped]);
    await admin.query('UPDATE catalog.contribution SET authority_id = $2 WHERE instance_id = $1', [relinked, third]);
    await admin.query('DELETE FROM catalog.instance WHERE id = $1', [removed]);
    const mine = await ok(lan, 'GET', `authority/${into}`);
    await ok(lan, 'PUT', `authority/${into}`, { ...mine, variants: [...mine.variants, 'Thêm tay'], note: 'Ghi tay' });
    expect(await undo(id)).toEqual({ authorityId: from, restored: 1, skipped: 3 });
    expect(await linksOf(kept)).toEqual([from]);
    expect(await linksOf(swapped)).toEqual([into, into]); // không đoán: người tên "Tay chuẩn" không bị nối sang "Tay cũ"
    expect(await linksOf(relinked)).toEqual([third]);
    expect(await ok(lan, 'GET', `authority/${into}`)).toMatchObject({ variants: ['Thêm tay'], note: 'Ghi tay' });
  });

  it('Từ chối: khác loại, hai người khác nhau, tự gộp, quá hạn, tên nhận đã xoá, uri đã có chủ mới', async () => {
    const people = [];
    for (const code of ['P-1', 'P-2']) people.push((await one('INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, $2, $2) RETURNING id', [a.id, code])).id);
    const [one1, two] = [await authority('Hai người 1', { kind: 'person', person: people[0] }), await authority('Hai người 2', { kind: 'person', person: people[1] })];
    const subject = await authority('Khác loại');
    const ask = (fromId: unknown, intoId: unknown) => call(boss, 'POST', 'authority/merge/preview', { fromId, intoId });
    expect((await ask(one1, two)).body.code).toBe('person_conflict');
    expect((await ask(one1, subject)).status).toBe(422);
    expect((await ask(subject, subject)).status).toBe(422);
    expect((await ask(subject, 'x')).status).toBe(422);
    expect((await ask(subject, randomUUID())).status).toBe(404);
    expect((await call(boss, 'POST', 'authority/merge', { fromId: subject, intoId: one1 })).body.fields.previewToken).toBeTruthy();

    const [old, into] = [await authority('Quá hạn', { uri: 'https://id.example/qua-han' }), await authority('Đích quá hạn')];
    const id = await merge(old, into);
    expect((await call(boss, 'DELETE', `authority/${into}`)).body.code).toBe('in_use'); // còn hoàn tác được thì chưa cho xoá
    await admin.query(`UPDATE catalog.authority_merge SET merged_at = now() - interval '30 days 1 minute' WHERE id = $1`, [id]);
    expect((await call(boss, 'POST', `authority/merges/${id}/undo`)).body.code).toBe('too_late');
    await admin.query(`UPDATE catalog.authority_merge SET merged_at = now() WHERE id = $1`, [id]);
    const thief = await authority('Chủ mới', { uri: 'https://id.example/qua-han' });
    const taken = await call(boss, 'POST', `authority/merges/${id}/undo`);
    expect([taken.body.code, taken.body.holder.id]).toEqual(['uri_taken', thief]);
    await admin.query('DELETE FROM catalog.authority WHERE id = $1', [into]);
    expect((await call(boss, 'POST', `authority/merges/${id}/undo`)).body.code).toBe('into_missing');
    expect((await call(boss, 'POST', `authority/merges/${randomUUID()}/undo`)).status).toBe(404);
  });

  it('Dữ liệu đổi sau khi xem trước thì không gộp gì', async () => {
    const [from, into] = [await authority('Cũ kỹ', { variants: ['v'] }), await authority('Đích cũ kỹ')];
    const doc = await record('Tài liệu xem trước', { subjects: [from], visibility: 'staff' });
    const changes: [string, string, unknown[]][] = [
      ['thêm liên kết', 'INSERT INTO catalog.instance_subject VALUES ($1, $2, $3)', [a.id, await record('Mới thêm'), from]],
      ['đổi tên', `UPDATE catalog.authority SET label = 'Cũ kỹ hơn' WHERE id = $1`, [from]],
      ['đổi tên khác của đích', `UPDATE catalog.authority SET variants = '{w}' WHERE id = $1`, [into]],
      ['tài liệu vừa công bố', `UPDATE catalog.instance SET visibility = 'public', first_public_at = now() WHERE id = $1`, [doc]],
    ];
    for (const [what, text, values] of changes) {
      const { previewToken } = await preview(from, into);
      await admin.query(text, values);
      const before = await everything();
      const reply = await call(boss, 'POST', 'authority/merge', { fromId: from, intoId: into, previewToken });
      expect([reply.status, reply.body.code], what).toEqual([409, 'stale_preview']);
      expect(await everything()).toEqual(before);
    }
    const reversed = await preview(from, into);
    expect((await call(boss, 'POST', 'authority/merge', { fromId: into, intoId: from, previewToken: reversed.previewToken })).body.code).toBe('stale_preview');
    expect((await call(boss, 'POST', 'authority/merge', { fromId: from, intoId: into, previewToken: 'x' })).body.code).toBe('stale_preview');
  });

  it('Hai người cùng gộp một cặp, hoặc gộp ngược chiều nhau: chỉ một lần thành công', async () => {
    for (let round = 0; round < 5; round++) {
      const [x, y] = [await authority(`Cùng lúc ${round} x`), await authority(`Cùng lúc ${round} y`)];
      await record(`Tranh nhau ${round}`, { subjects: [x, y] });
      const before = await everything();
      const [forward, back] = [await preview(x, y), await preview(y, x)];
      const replies = await Promise.all([
        call(boss, 'POST', 'authority/merge', { fromId: x, intoId: y, previewToken: forward.previewToken }),
        call(boss, 'POST', 'authority/merge', { fromId: x, intoId: y, previewToken: forward.previewToken }),
        call(boss, 'POST', 'authority/merge', { fromId: y, intoId: x, previewToken: back.previewToken }),
      ]);
      expect(replies.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
      const { mergeId } = replies.find(({ status }) => status === 201)!.body;
      const undone = await Promise.all([call(boss, 'POST', `authority/merges/${mergeId}/undo`), call(boss, 'POST', `authority/merges/${mergeId}/undo`)]);
      expect(undone.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(await everything()).toEqual(before);
    }
  });

  it('Gộp trong lúc nhiều người đang biên mục: không khoá chéo, không mất liên kết nào', async () => {
    for (let round = 0; round < 6; round++) {
      const kind = round % 2 ? 'person' : 'subject';
      const [from, into] = [await authority(`Bận ${round} cũ`, { kind }), await authority(`Bận ${round} chuẩn`, { kind })];
      const form = (title: string) => ({
        kind: 'book', title, language: 'vi', contributors: kind === 'person' ? [{ name: 'Ai đó', role: 'author', authorityId: from }] : [],
        subjects: [`Bận ${round} khác`, ...(kind === 'subject' ? [`Bận ${round} cũ`] : [])],
      });
      const docs = [];
      for (let n = 0; n < 4; n++) docs.push(await ok(lan, 'POST', 'cataloging/records', { form: form(`Bận ${round} số ${n} ${randomUUID()}`), acceptDuplicates: true }));
      const { previewToken } = await preview(from, into);
      const replies = await Promise.all([
        call(boss, 'POST', 'authority/merge', { fromId: from, intoId: into, previewToken }),
        ...docs.map((doc) => call(lan, 'PUT', `cataloging/records/${doc.id}`, { version: doc.version, acceptDuplicates: true, form: { ...doc.form, subjects: [...doc.form.subjects, `Thêm ${round}`] } })),
        call(lan, 'POST', 'cataloging/records', { form: form(`Bận ${round} mới ${randomUUID()}`), acceptDuplicates: true }),
      ]);
      for (const { status, text } of replies) expect([200, 201, 409, 422], text).toContain(status);
      const dangling = await admin.query('SELECT 1 FROM catalog.contribution WHERE authority_id = $1 UNION ALL SELECT 1 FROM catalog.instance_subject WHERE authority_id = $1', [from]);
      if (replies[0]!.status === 201) expect(dangling.rowCount).toBe(0);
      for (const doc of docs) expect((kind === 'person' ? await linksOf(doc.id) : await subjectsOf(doc.id)).some((id) => id === from || id === into)).toBe(true);
    }
  });

  it('Tối đa 5.000 liên kết; đúng 5.000 thì gộp và hoàn tác được', async () => {
    const [from, into] = [await authority('Rất nhiều'), await authority('Đích rất nhiều')];
    const add = (count: number) => admin.query(`
      WITH made AS (INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) SELECT $1, 'book', 'Lô ' || n, 'public', now() FROM generate_series(1, $3::int) n RETURNING id)
      INSERT INTO catalog.instance_subject SELECT $1, id, $2 FROM made`, [a.id, from, count]);
    await add(5_001);
    const refused = await call(boss, 'POST', 'authority/merge/preview', { fromId: from, intoId: into });
    expect([refused.status, refused.body.code, refused.body.links]).toEqual([422, 'too_many_links', 5_001]);
    await admin.query('DELETE FROM catalog.instance_subject WHERE (tenant_id, authority_id, instance_id) IN (SELECT tenant_id, authority_id, instance_id FROM catalog.instance_subject WHERE authority_id = $1 LIMIT 1)', [from]);
    const before = await everything();
    const id = await merge(from, into);
    expect(await undo(id)).toMatchObject({ restored: 5_000, skipped: 0 });
    expect(await everything()).toEqual(before);
  }, 120_000);
});

describe('Nối biểu ghi với tên chuẩn', () => {
  const form = (contributors: object[]) => ({ kind: 'book', title: `Sách ${randomUUID()}`, language: 'vi', contributors, subjects: [], isbn: [], issn: [], doi: [] });
  const create = (contributors: object[]) => ok(lan, 'POST', 'cataloging/records', { form: form(contributors) });

  it('Chọn tên chuẩn thì nối, giữ tên người gõ; bỏ chọn thì gỡ', async () => {
    const id = await authority('Trịnh Công Sơn', { kind: 'person' });
    const made = await create([{ name: 'T.C. Sơn', role: 'author', authorityId: id }, { name: 'Ai khác', role: 'editor' }]);
    expect(made.form.contributors).toEqual([{ name: 'T.C. Sơn', role: 'author', authorityId: id }, { name: 'Ai khác', role: 'editor' }]);
    expect(made.authorities).toEqual({ [id]: 'Trịnh Công Sơn' });
    const freed = await ok(lan, 'PUT', `cataloging/records/${made.id}`, { version: made.version, form: { ...made.form, contributors: [{ name: 'T.C. Sơn', role: 'author', authorityId: null }] } });
    expect(freed.form.contributors).toEqual([{ name: 'T.C. Sơn', role: 'author' }]);
    expect(await linksOf(made.id)).toEqual([null]);
  });

  it('Bên gửi không biết authorityId: giữ liên kết theo tên như trước, không sinh thay đổi giả', async () => {
    const id = await authority('Văn Cao', { kind: 'person' });
    const made = await create([{ name: 'Văn Cao', role: 'author', authorityId: id }]);
    const plain = { ...made.form, contributors: [{ name: 'Văn Cao', role: 'author' }] };
    const same = await ok(lan, 'PUT', `cataloging/records/${made.id}`, { version: made.version, form: plain });
    expect(same.version).toBe(made.version);
    await ok(lan, 'PUT', `cataloging/records/${made.id}`, { version: made.version, form: { ...plain, contributors: [{ name: 'Người mới', role: 'author' }, ...plain.contributors] } });
    expect(await linksOf(made.id)).toEqual([null, id]);
    // MARC không mang mã nội bộ, và sửa MARC không làm mất liên kết.
    const marc = await ok(lan, 'GET', `cataloging/records/${made.id}/marc`);
    expect(marc.text).not.toContain(id);
    await ok(lan, 'PUT', `cataloging/records/${made.id}/marc`, { version: marc.version, text: `${marc.text.trimEnd()}\n=500  \\\\$aGhi chú\n` });
    expect(await linksOf(made.id)).toEqual([null, id]);
  });

  it('Mã sai, tên của trường khác, đề mục hay tên vừa bị gộp: báo ở mục tác giả, không lưu gì', async () => {
    const foreign = await authority('Của trường B', { kind: 'person', school: b });
    const [from, into] = [await authority('Vừa gộp', { kind: 'person' }), await authority('Nơi nhận', { kind: 'person' })];
    await merge(from, into);
    for (const authorityId of ['x', 7, randomUUID(), foreign, from, await authority('Là đề mục')]) {
      const reply = await call(lan, 'POST', 'cataloging/records', { form: form([{ name: 'Ai', role: 'author', authorityId }]) });
      expect([reply.status, Object.keys(reply.body.fields)], String(authorityId)).toEqual([422, ['contributors']]);
    }
  });

  it('Đang mở biểu mẫu thì có người gộp: lưu bị báo xung đột, không dựng lại đề mục cũ', async () => {
    const into = await authority('Đề mục đúng');
    const made = await ok(lan, 'POST', 'cataloging/records', { form: { ...form([]), subjects: ['Đề mục sai'] } });
    const [from] = await subjectsOf(made.id);
    await merge(from!, into);
    const reply = await call(lan, 'PUT', `cataloging/records/${made.id}`, { version: made.version, form: { ...made.form, title: 'Đổi nhan đề' } });
    expect([reply.status, reply.body.code]).toEqual([409, 'conflict']);
    expect(reply.body.current.form.subjects).toEqual(['Đề mục đúng']);
  });
});
