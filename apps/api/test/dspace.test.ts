import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { createPool } from '../src/database/pool.js';
import { fileName } from '../src/modules/access/public-files.js';
import { Handles } from '../src/modules/catalog/public.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { bitstreamIn, plainQuery } from '../src/modules/integration/dspace.controller.js';
import { readToken, tokenOf, xml } from '../src/modules/integration/oai.js';
import { Addresses } from '../src/tenancy/addresses.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { createSchool, type School } from './schools.js';

// Hợp đồng với LMS (docs/08-tuong-thich-dspace.md), với PostgreSQL và OpenSearch thật.
const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let worker: Pool;
let runner: TenantRunner;
let a: School;
let b: School;
let empty: School; // chưa có tiền tố handle, chưa có tên miền kho
let librarian: string;
const prefixes = new Map<string, string>();

const kho = (school: School) => `kho.${school.host}`;
const server = (school: School) => `http://${kho(school)}/server`;
const get = (school: School, path: string) => app.inject({ url: path, headers: { host: kho(school) } });
const json = async (school: School, path: string) => {
  const reply = await get(school, path);
  expect(reply.statusCode, `${path}: ${reply.body}`).toBe(200);
  return reply.json();
};
interface Item { uuid: string; handle: string | null; name: string; metadata: Record<string, { value: string; place: number }[]> }
const search = async (school: School, query: string) => {
  const { page, _embedded } = (await json(school, `/server/api/discover/search/objects?${query}`))._embedded.searchResult;
  const items: Item[] = _embedded.objects.map((o: { _embedded: { indexableObject: Item } }) => o._embedded.indexableObject);
  return { page, items, names: items.map(({ name }) => name) };
};
const q = (text: string) => `query=${encodeURIComponent(text)}&dsoType=ITEM&page=0&size=10`;
const item = (school: School, id: string) => get(school, `/server/api/core/items/${id}?embed=bundles/bitstreams`);
const filesOf = async (school: School, id: string) =>
  (await item(school, id)).json()._embedded.bundles._embedded.bundles.flatMap((bundle: { name: string; _embedded: { bitstreams: { _embedded: { bitstreams: object[] } } } }) => {
    expect(bundle.name).toBe('ORIGINAL');
    return bundle._embedded.bitstreams._embedded.bitstreams;
  });
const canDownload = async (school: School, uri: string, feature = 'canDownload') =>
  (await json(school, `/server/api/authz/authorizations/search/object?uri=${encodeURIComponent(uri)}&feature=${feature}`)).page.totalElements;

let minute = 0;
/** Tài liệu đã công bố, mỗi tài liệu sau công bố muộn hơn một phút. */
async function add(school: School, title: string, more: { visibility?: string; collection?: string; authors?: string[]; handle?: boolean } = {}): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at, updated_at)
     VALUES ($1, 'book', $2, $3, CASE WHEN $3 <> 'staff' THEN timestamptz '2026-01-01' + make_interval(mins => $4) END, timestamptz '2026-01-01' + make_interval(mins => $4))
     RETURNING id`, [school.id, title, more.visibility ?? 'public', ++minute]);
  const { id } = rows[0];
  if (more.collection) await admin.query('INSERT INTO catalog.instance_collection VALUES ($1, $2, $3)', [school.id, id, more.collection]);
  for (const [i, name] of (more.authors ?? []).entries())
    await admin.query('INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)', [school.id, id, i, name]);
  return id;
}
interface Policy { level: string; embargo?: string; until?: string; onsite?: boolean; groups?: string[]; file?: boolean; label?: string }
async function addFile(school: School, instanceId: string, { level, embargo, until, onsite, groups, file = true, label = 'Toàn văn' }: Policy): Promise<string> {
  const { rows } = await admin.query(
    `WITH l AS (INSERT INTO access.licence (tenant_id, name, basis, valid, concurrent_limit) VALUES ($1, 'x', 'author_grant', daterange('2000-01-01', $3), 1) RETURNING id),
          o AS (INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, $4) RETURNING id)
     SELECT l.id AS licence, o.id AS object FROM l, o`, [school.id, instanceId, until ?? null, label]);
  const { licence, object } = rows[0];
  await admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until, onsite_only, affiliations) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [school.id, object, licence, level, embargo ?? null, onsite ?? false, groups ?? null]);
  if (file) await addVersion(school, object, 1, 100);
  return object;
}
const addVersion = (school: School, object: string, version: number, size: number, status = 'clean') =>
  admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
     VALUES ($1, $2, $3, 'reading', $4, 'application/pdf', $5, sha256('x'), $6)`, [school.id, object, version, `${object}/${version}`, size, status]);
const addCollection = async (school: School, name: string): Promise<string> =>
  (await admin.query(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, jsonb_build_object('vi', $2::text)) RETURNING id`, [school.id, name])).rows[0].id;
async function sync(...schools: School[]) {
  for (const school of schools) {
    await runner.runFor(school.id, async () => {
      while ((await app.get(Indexer).drain()) > 0);
    });
    await fetch(`${OPENSEARCH}/${school.slug}-instance/_refresh`, { method: 'POST' });
  }
}
const fillHandles = (school: School) => app.get(TenantContext).run(school, async () => {
  let total = 0;
  for (let n; (n = await app.get(Handles, { strict: false }).fill()) > 0; ) total += n;
  return total;
});
const cataloging = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
  const reply = await app.inject({ method, url: `/v1/cataloging/${path}`, headers: { host: a.host, authorization: `Bearer ${librarian}` }, ...(payload && { payload }) });
  expect([200, 201], reply.body).toContain(reply.statusCode);
  return reply.json();
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b, empty] = [await createSchool(admin, 'dsa'), await createSchool(admin, 'dsb'), await createSchool(admin, 'dsc')];
  idp = await TestIdp.start({});
  for (const [i, school] of [a, b].entries()) {
    const prefix = `20.500.${Date.now() % 1_000_000}${i}`;
    prefixes.set(school.id, prefix);
    await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [school.id, prefix]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'repo', true, now())`, [kho(school), school.id]);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
      [school.id, { issuer: idp.issuer, web_client_id: `${school.slug}-web`, admin_client_id: `${school.slug}-admin`, code_claim: 'student_code' }]);
  }
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Thủ thư') RETURNING id`, [a.id, sub]);
  await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, 'cataloger')`, [a.id, rows[0].id]);
  librarian = await idp.accessToken(sub, `${a.slug}-admin`);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', OPENSEARCH_URL: OPENSEARCH });
  process.env.ALLOW_HTTP = '1'; // máy chủ định danh giả chạy http
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
}, 60_000);
afterAll(async () => {
  for (const { slug } of [a, b]) {
    const names = Object.keys(await (await fetch(`${OPENSEARCH}/${slug}-instance-v*/_alias`)).json() as object);
    for (const name of names) await fetch(`${OPENSEARCH}/${name}`, { method: 'DELETE' });
  }
  await app?.close();
  await Promise.all([worker?.end(), admin?.end(), idp?.stop()]);
  delete process.env.OPENSEARCH_URL;
});

describe('Đọc dữ liệu từ ngoài', () => {
  it('Bỏ ký tự thoát của Solr, còn lại là chữ thường', () => {
    expect(plainQuery('C\\+\\+')).toBe('C++');
    expect(plainQuery('a\\\\b')).toBe('a\\b');
    expect(plainQuery('cuối\\')).toBe('cuối\\');
    expect(plainQuery('*:*')).toBe('');
    expect(plainQuery('x'.repeat(900))).toHaveLength(200);
  });
  it('Chỉ nhận địa chỉ tệp do chính mình phát ra', () => {
    const id = randomUUID();
    const base = 'https://kho.a.example/server';
    const good = `${base}/api/core/bitstreams/${id}`;
    expect(bitstreamIn(good, base)).toBe(id);
    for (const bad of [
      '', id, `${good}/content`, `${good}?x=1`, `${good}/../${randomUUID()}`, good.replace('https', 'http'), good.replace('kho.a', 'kho.b'),
      `https://xau.example/?${good}`, `https://kho.a.example@xau.example/server/api/core/bitstreams/${id}`, good.replace('bitstreams', 'items'),
    ]) expect(bitstreamIn(bad, base), bad).toBeNull();
  });
  it('Tên tệp ngắn gọn, luôn có phần mở rộng', () => {
    expect(fileName('Đại số "nâng cao" / tập 1', 'Toàn văn', 'application/pdf')).toBe('Đại số nâng cao tập 1 - Toàn văn.pdf');
    const long = fileName('rất dài '.repeat(40), 'Phụ lục', 'application/pdf');
    expect(long).toMatch(/(rất|dài)… - Phụ lục\.pdf$/);
    expect(long.length).toBeLessThan(125);
  });
  it('XML bỏ ký tự cấm và thoát phần còn lại', () => {
    expect(xml('a\u0000\u000b<b> & "c" 😀\ud800')).toBe('a&lt;b&gt; &amp; &quot;c&quot; 😀');
  });
  it('Token tự chứa vị trí; token sửa bậy bị từ chối chứ không gây lỗi', () => {
    const listing = { from: null, until: '2026-01-01T00:00:00.000Z', set: 'digital', after: { at: '2025-01-01T00:00:00.123456Z', id: randomUUID() }, cursor: 1000 };
    expect(readToken(tokenOf(listing))).toEqual(listing);
    const make = (...value: unknown[]) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const at = '2025-01-01T00:00:00.123456Z';
    for (const bad of ['', 'x', make(), make(null, null, null, '2025-13-01T00:00:00.123456Z', randomUUID(), 1), make(null, null, null, '2025-02-30T00:00:00.123456Z', randomUUID(), 1),
      make(null, null, null, at, 'x', 1), make("'; DROP", null, null, at, randomUUID(), 1), make(null, null, 1, at, randomUUID(), 1), make(null, null, null, at, randomUUID(), -1)]) {
      expect(() => readToken(bad), bad).toThrow(/resumptionToken/);
    }
  });
});

it('Máy thật: mọi địa chỉ đưa ra ngoài là https, không kèm cổng', async () => {
  const addresses = new Addresses(app.get(Database), { allowHttp: false, ports: { web: null, media: null, repo: null } });
  const of = (school: School, name: 'web' | 'media' | 'repo') => app.get(TenantContext).run(school, () => addresses.of(name));
  expect([await of(a, 'repo'), await of(a, 'web'), await of(a, 'media')]).toEqual([`https://${kho(a)}`, `https://${a.host}`, null]);
});

describe('Handle', () => {
  const form = (title: string) => ({
    kind: 'book', title, subtitle: null, language: 'vi', publisher: null, publishedYear: 2020, abstract: { vi: null, en: null },
    contributors: [], subjects: [], isbn: [], issn: [], doi: [],
  });
  const handleOf = async (id: string) => (await item(a, id)).json().handle;

  it('Cấp khi công bố lần đầu; gỡ, sửa rồi công bố lại thì giữ nguyên', async () => {
    const draft = await cataloging('POST', 'records', { form: form('Handle một') });
    const count = async () => (await admin.query(`SELECT count(*)::int AS n FROM catalog.identifier WHERE instance_id = $1 AND scheme = 'handle'`, [draft.id])).rows[0].n;
    expect(await count()).toBe(0);
    let { version } = await cataloging('PUT', `records/${draft.id}/visibility`, { visibility: 'public', version: draft.version });
    const handle = await handleOf(draft.id);
    expect(handle).toMatch(new RegExp(`^${prefixes.get(a.id)}/\\d+$`));
    ({ version } = await cataloging('PUT', `records/${draft.id}/visibility`, { visibility: 'withdrawn', version }));
    expect((await item(a, draft.id)).statusCode).toBe(404);
    ({ version } = await cataloging('PUT', `records/${draft.id}`, { form: { ...form('Tên mới'), doi: ['10.1000/abc'] }, version }));
    await cataloging('PUT', `records/${draft.id}/visibility`, { visibility: 'public', version });
    expect(await handleOf(draft.id)).toBe(handle);
    expect(await count()).toBe(1);
  });

  it('Công bố nhiều cuốn cùng lúc: mỗi cuốn một số', async () => {
    const drafts = await Promise.all(Array.from({ length: 8 }, (_, i) => cataloging('POST', 'records', { form: form(`Song song ${i} ${randomUUID()}`) })));
    await Promise.all(drafts.map(({ id, version }) => cataloging('PUT', `records/${id}/visibility`, { visibility: 'public', version })));
    expect(new Set(await Promise.all(drafts.map(({ id }) => handleOf(id)))).size).toBe(8);
  });

  it('Cấp bù cho tài liệu công bố trước khi có tiền tố, không cấp cho bản nháp', async () => {
    await add(empty, 'Bản nháp', { visibility: 'staff' });
    expect(await fillHandles(empty)).toBe(0);
    await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [empty.id, `${prefixes.get(a.id)}9`]);
    expect(await fillHandles(empty)).toBe(1);
    expect(await fillHandles(empty)).toBe(0);
  });

  it('Tra handle: đúng trường, đúng tài liệu đang công khai', async () => {
    const id = await add(a, 'Tra handle');
    await fillHandles(a);
    const handle = await handleOf(id);
    const find = (school: School, value: string) => app.inject({ url: `/v1/handles/${value}`, headers: { host: school.host } });
    expect((await find(a, handle)).json()).toEqual({ id, title: 'Tra handle' });
    expect((await find(b, handle)).statusCode).toBe(404);
    expect((await find(a, `${prefixes.get(a.id)}/999999`)).statusCode).toBe(404);
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = $1`, [id]);
    expect((await find(a, handle)).statusCode).toBe(404);
  });
});

describe('REST kiểu DSpace', () => {
  it('/api: tên thư viện và địa chỉ của đúng trường; tên miền lạ và trường chưa mở kho là 404', async () => {
    const root = await json(a, '/server/api');
    expect(root).toMatchObject({ dspaceVersion: 'UniLib 1.0', dspaceUI: `http://${a.host}`, dspaceServer: server(a) });
    expect(root.dspaceName).toContain('Thư viện');
    expect((await json(b, '/server/api')).dspaceServer).toBe(server(b));
    for (const host of [empty.host, 'la.example']) expect((await app.inject({ url: '/server/api', headers: { host } })).statusCode, host).toBe(404);
  });

  it('Siêu dữ liệu theo đúng bảng ánh xạ', async () => {
    const id = await add(a, 'Tối ưu hoá mạng cảm biến', { authors: ['Nguyễn Văn A', 'Trần B'] });
    await admin.query(`UPDATE catalog.instance SET subtitle = 'Lý thuyết', kind = 'thesis', publisher = 'NXB X', published_year = 2025, abstract = $2 WHERE id = $1`,
      [id, { en: 'Abstract', vi: 'Tóm tắt' }]);
    await admin.query(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, role) VALUES ($1, $2, 9, 'Người hướng dẫn', 'advisor')`, [a.id, id]);
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', '9780306406157'), ($1, $2, 'doi', '10.1/x'), ($1, $2, 'local', 'NOI-BO')`, [a.id, id]);
    const before = (await item(a, id)).json();
    expect(before.handle).toBeNull();
    expect(before.metadata['dc.identifier.uri'][0].value).toBe(`http://${a.host}/items/${id}`);
    await fillHandles(a);
    const body = (await item(a, id)).json();
    expect(body).toMatchObject({ uuid: id, name: 'Tối ưu hoá mạng cảm biến: Lý thuyết', type: 'item', withdrawn: false });
    expect(body.handle).toMatch(/^[\d.]+\/\d+$/);
    const values = Object.fromEntries(Object.entries((body as Item).metadata).map(([key, list]) => [key, list.map(({ value }) => value)]));
    expect(values).toEqual({
      'dc.title': ['Tối ưu hoá mạng cảm biến: Lý thuyết'], 'dc.contributor.author': ['Nguyễn Văn A', 'Trần B'], 'dc.date.issued': ['2025'],
      'dc.type': ['Thesis'], 'dc.publisher': ['NXB X'], 'dc.language.iso': ['vi'], 'dc.description.abstract': ['Tóm tắt', 'Abstract'],
      'dc.identifier.uri': [`http://${a.host}/handle/${body.handle}`], 'dc.identifier.isbn': ['9780306406157'], 'dc.identifier.doi': ['https://doi.org/10.1/x'],
    });
    expect(JSON.stringify(body)).not.toMatch(/hướng dẫn|NOI-BO/);
    expect(body._embedded.bundles._embedded.bundles).toEqual([]);
    expect((await json(a, `/server/api/core/items/${id}`))._embedded).toBeUndefined();
  });

  const untraced = (text: string) => text.replace(/,"traceId":"[0-9a-f]{32}"/, ''); // traceId khác nhau theo từng yêu cầu
  it('Không công khai, của trường khác, mã sai: đều 404 và giống hệt nhau', async () => {
    const staff = await add(a, 'Nháp bí mật', { visibility: 'staff' });
    const gone = await add(a, 'Đã gỡ', { visibility: 'withdrawn' });
    const replies = await Promise.all([staff, gone, b.instanceId, randomUUID(), 'khong-phai-uuid'].map((id) => item(a, id)));
    for (const { statusCode, body } of replies) expect([statusCode, untraced(body).replace(/"path":"[^"]*"/, '')]).toEqual([404, untraced(replies[0]!.body).replace(/"path":"[^"]*"/, '')]);
    for (const id of [staff, gone]) {
      const file = await addFile(a, id, { level: 'open' });
      expect(await canDownload(a, `${server(a)}/api/core/bitstreams/${file}`)).toBe(0);
      expect((await get(a, `/server/api/core/bitstreams/${file}`)).statusCode).toBe(404);
    }
  });

  it('Quyền từng tệp theo bảng ở docs/08 mục 8.5', async () => {
    const id = await add(a, 'Sách nhiều tệp');
    const cases: [string, Policy, number | 'ẩn'][] = [
      ['mở', { level: 'open' }, 1],
      ['mở, đã hết embargo', { level: 'open', embargo: '2020-01-01' }, 1],
      ['mở, còn embargo', { level: 'open', embargo: '2099-01-01' }, 0],
      ['mở, giấy phép hết hạn', { level: 'open', until: '2020-01-01' }, 0],
      ['mở, chỉ tại thư viện', { level: 'open', onsite: true }, 0],
      ['mở, theo nhóm', { level: 'open', groups: ['staff'] }, 0],
      ['đăng nhập', { level: 'authenticated' }, 0],
      ['chỉ đọc online', { level: 'read_online' }, 0],
      ['mượn số', { level: 'controlled_loan' }, 0],
      ['đóng', { level: 'closed' }, 'ẩn'],
      ['chưa có tệp', { level: 'open', file: false }, 'ẩn'],
    ];
    const ids = new Map<string, string>();
    for (const [label, policy] of cases) ids.set(label, await addFile(a, id, { ...policy, label }));
    // Khách đứng trong mạng thư viện cũng không làm máy chủ LMS thấy nhiều hơn.
    await admin.query(`UPDATE iam.library SET networks = '{0.0.0.0/0,::/0}' WHERE tenant_id = $1`, [a.id]);
    const listed = await filesOf(a, id);
    for (const [label, , expected] of cases) {
      const file = listed.find(({ uuid }: { uuid: string }) => uuid === ids.get(label));
      if (expected === 'ẩn') {
        expect(file, label).toBeUndefined();
        expect(await canDownload(a, `${server(a)}/api/core/bitstreams/${ids.get(label)}`), label).toBe(0);
        continue;
      }
      expect(file.name, label).toMatch(/^Sách nhiều tệp - .+\.pdf$/);
      expect(file).toMatchObject({ sizeBytes: 100, _links: { self: { href: `${server(a)}/api/core/bitstreams/${file.uuid}` } } });
      expect(await canDownload(a, file._links.self.href), label).toBe(expected);
      expect((await get(a, new URL(file._links.self.href).pathname)).json()).toMatchObject({ uuid: file.uuid, name: file.name });
    }
    await admin.query(`UPDATE iam.library SET networks = '{}' WHERE tenant_id = $1`, [a.id]);
    const open = `${server(a)}/api/core/bitstreams/${ids.get('mở')}`;
    expect(await canDownload(a, open, 'canDelete')).toBe(0);
    expect(await canDownload(a, open.replace(kho(a), 'xau.example'))).toBe(0);
    expect(await canDownload(b, open.replace(kho(a), kho(b)))).toBe(0);
    expect((await json(a, '/server/api/authz/authorizations/search/object')).page.totalElements).toBe(0);
  });

  it('Thay tệp: mã giữ nguyên, cỡ theo bản mới đã quét sạch', async () => {
    const id = await add(a, 'Sách thay tệp');
    const object = await addFile(a, id, { level: 'open' });
    await addVersion(a, object, 2, 222);
    await addVersion(a, object, 3, 333, 'pending');
    expect(await filesOf(a, id)).toMatchObject([{ uuid: object, sizeBytes: 222 }]);
  });
});

describe('Tìm kiếm cho LMS', () => {
  let physics: string;
  const ids: string[] = [];
  beforeAll(async () => {
    physics = await addCollection(b, 'Vật lý');
    await admin.query(`UPDATE catalog.instance SET first_public_at = '2025-01-01', visibility = 'withdrawn' WHERE id = $1`, [b.instanceId]);
    for (let i = 0; i < 25; i++) ids.push(await add(b, `Lập trình C++ tập ${i}`, i % 5 === 0 ? { collection: physics } : {}));
    await addFile(b, ids[0]!, { level: 'open' });
    await addFile(b, ids[1]!, { level: 'read_online' });
    await addFile(b, ids[2]!, { level: 'closed' });
    await add(b, 'Quang học', { collection: physics });
    await add(b, 'Lập trình nháp', { visibility: 'staff' });
    await add(a, 'Lập trình C++ của trường A');
    await fillHandles(b);
    await sync(a, b);
  });

  it('Ô trống, không có tham số query: mọi tài liệu công khai, mới công bố trước, sang trang không lặp hay sót', async () => {
    const seen: string[] = [];
    for (let page = 0; page < 3; page++) {
      const found = await search(b, `dsoType=ITEM&page=${page}&size=10`);
      expect(found.page).toEqual({ number: page, size: 10, totalPages: 3, totalElements: 26 });
      seen.push(...found.names);
    }
    expect(seen).toEqual(['Quang học', ...Array.from({ length: 25 }, (_, i) => `Lập trình C++ tập ${24 - i}`)]);
    expect(await search(b, 'page=99')).toMatchObject({ names: [], page: { totalElements: 26 } });
    expect((await search(b, '')).page).toMatchObject({ number: 0, size: 10 });
    expect((await search(b, 'size=5000')).page.size).toBe(100);
  });

  it('Có từ khoá: không dấu, ký tự Solr đã thoát, đúng trường, thứ tự ổn định', async () => {
    const seen = new Set<string>();
    for (let page = 0; page < 3; page++) {
      const found = await search(b, `query=${encodeURIComponent('lap trinh C\\+\\+')}&dsoType=ITEM&page=${page}&size=10`);
      expect(found.page).toMatchObject({ totalPages: 3, totalElements: 25 });
      for (const { uuid, handle, metadata } of found.items) {
        expect(uuid).toMatch(UUID);
        expect(handle).toMatch(/^[\d.]+\/\d+$/);
        expect(metadata['dc.title']).toHaveLength(1);
        seen.add(uuid);
      }
    }
    expect(seen).toEqual(new Set(ids));
    for (const odd of ['title\\:x\\"', '\\(', 'a OR b AND NOT', '\\*\\:\\*', '"', '{}', '%00']) await search(b, q(odd));
  });

  it('Lọc theo bộ sưu tập và tài liệu có bản số, cả khi ô trống', async () => {
    const digital = 'f.has_content_in_original_bundle=true,equals';
    for (const query of [q('lập trình'), 'dsoType=ITEM']) {
      expect((await search(b, `${query}&${digital}`)).names.sort(), query).toEqual(['Lập trình C++ tập 0', 'Lập trình C++ tập 1']);
      expect((await search(b, `${query}&${digital}&scope=${physics}`)).names, query).toEqual(['Lập trình C++ tập 0']);
      expect((await search(b, `${query}&scope=${randomUUID()}`)).names).toEqual([]);
    }
    expect((await search(b, `${q('lập trình')}&scope=${physics}`)).page.totalElements).toBe(5);
    expect((await search(b, `scope=${physics}`)).page.totalElements).toBe(6);
    expect((await get(b, '/server/api/discover/search/objects?scope=x')).statusCode).toBe(400);
    expect((await search(b, 'dsoType=COLLECTION')).names).toEqual([]);
  });

  it('Máy tìm kiếm hỏng: vẫn tìm được, vẫn đúng bộ lọc', async () => {
    const down = await import('../src/modules/discovery/public.js').then(({ SearchService }) => app.get(SearchService, { strict: false }));
    Object.assign(down, { brokenUntil: Date.now() + 60_000 });
    try {
      expect((await search(b, `${q('lap trinh')}&scope=${physics}`)).page.totalElements).toBe(5);
      expect((await search(b, `${q('lap trinh')}&f.has_content_in_original_bundle=true,equals`)).page.totalElements).toBe(2);
    } finally {
      Object.assign(down, { brokenUntil: 0 });
    }
  });

  it('Vừa gỡ thì biến mất ngay, dù chỉ mục chưa kịp cập nhật', async () => {
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = $1`, [ids[7]]);
    expect((await search(b, q('lập trình tập 7'))).items.map(({ uuid }) => uuid)).not.toContain(ids[7]);
    await admin.query(`UPDATE catalog.instance SET visibility = 'public' WHERE id = $1`, [ids[7]]);
  });

  it('Thứ tự kết quả tìm kiếm vẫn xa hơn 10.000 thì trả trang rỗng, không báo lỗi', async () => {
    expect(await search(b, `query=lap+trinh&page=5000&size=10`)).toMatchObject({ names: [], page: { totalElements: 25 } });
  });
});

describe('OAI-PMH', () => {
  const ask = async (school: School, params: string, post = false) => {
    const reply = await app.inject({
      method: post ? 'POST' : 'GET', url: `/server/oai/request${post ? '' : `?${params}`}`, headers: { host: kho(school), ...(post && { 'content-type': 'application/x-www-form-urlencoded' }) },
      ...(post && { payload: params }),
    });
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.headers['content-type']).toBe('text/xml; charset=utf-8');
    return reply.body;
  };
  const errorOf = (body: string) => /<error code="(\w+)">/.exec(body)?.[1] ?? null;
  const headers = (body: string) => [...body.matchAll(/<header( status="deleted")?><identifier>([^<]+)<\/identifier><datestamp>([^<]+)<\/datestamp>(.*?)<\/header>/g)]
    .map(([, gone, id, at, sets]) => ({ id: id!, at: at!, deleted: !!gone, sets: [...sets!.matchAll(/<setSpec>([^<]+)/g)].map((m) => m[1]) }));
  const LIST = 'verb=ListRecords&metadataPrefix=oai_dc';
  let school: School;
  let ids: string[];
  let shelf: string;

  beforeAll(async () => {
    school = await createSchool(admin, 'dso');
    await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [school.id, `${prefixes.get(a.id)}77`]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'repo', true, now())`, [kho(school), school.id]);
    await admin.query('DELETE FROM catalog.item WHERE tenant_id = $1', [school.id]);
    await admin.query('DELETE FROM catalog.instance WHERE tenant_id = $1', [school.id]);
    shelf = await addCollection(school, 'Luận văn & khoá luận');
    ids = [await add(school, 'Một <"&\u0007'), await add(school, 'Hai', { collection: shelf }), await add(school, 'Ba', { visibility: 'withdrawn' })];
    // Bản nháp có handle, chẳng hạn nhập tay từ nơi khác: vẫn không được lộ.
    const draft = await add(school, 'Bản nháp', { visibility: 'staff' });
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [school.id, draft, `${prefixes.get(a.id)}77/nhap`]);
    // Tài liệu đã gỡ có handle từ lúc còn công khai.
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [school.id, ids[2], `${prefixes.get(a.id)}77/0`]);
    await fillHandles(school);
    await addFile(school, ids[1]!, { level: 'read_online' });
    for (const [i, id] of ids.entries()) await admin.query(`UPDATE catalog.instance SET updated_at = $2 WHERE id = $1`, [id, `2026-03-0${i + 1}T10:00:00.654321Z`]);
  });

  it('ListRecords: bản đã gỡ báo deleted, bản nháp không bao giờ hiện, định danh đầu tiên là trang tài liệu', async () => {
    const body = await ask(school, LIST);
    const found = headers(body);
    expect(found.map(({ at, deleted, sets }) => ({ at, deleted, sets }))).toEqual([
      { at: '2026-03-01T10:00:00Z', deleted: false, sets: [] },
      { at: '2026-03-02T10:00:00Z', deleted: false, sets: ['digital', `col_${shelf}`] },
      { at: '2026-03-03T10:00:00Z', deleted: true, sets: [] },
    ]);
    expect(body).not.toContain('nháp');
    expect(errorOf(await ask(school, `verb=GetRecord&metadataPrefix=oai_dc&identifier=oai:${school.host}:${prefixes.get(a.id)}77/nhap`))).toBe('idDoesNotExist');
    expect(body).not.toContain('Ba</dc:title>');
    expect(body).toContain('<dc:title>Một &lt;&quot;&amp;</dc:title>');
    expect(body).toContain('<dc:format>application/pdf</dc:format>');
    expect(body).not.toContain('<resumptionToken');
    const handle = found[0]!.id.split(':')[2];
    expect(found[0]!.id).toBe(`oai:${school.host}:${handle}`);
    expect(/<dc:identifier>([^<]+)/.exec(body)![1]).toBe(`http://${school.host}/handle/${handle}`);
    expect(await ask(school, LIST, true)).toContain(found[0]!.id); // POST cũng phải nhận
  });

  it('from, until theo giây và theo ngày, tính cả hai đầu', async () => {
    const days = async (rest: string) => headers(await ask(school, `verb=ListIdentifiers&metadataPrefix=oai_dc&${rest}`)).map(({ at }) => at.slice(8, 10));
    expect(await days('from=2026-03-02T10:00:00Z')).toEqual(['02', '03']);
    expect(await days('from=2026-03-02T10:00:01Z')).toEqual(['03']);
    expect(await days('until=2026-03-02T10:00:00Z')).toEqual(['01', '02']);
    expect(await days('until=2026-03-02T09:59:59Z')).toEqual(['01']);
    expect(await days('from=2026-03-02&until=2026-03-02')).toEqual(['02']);
    expect(await days('set=digital')).toEqual(['02']);
    expect(await days(`set=col_${shelf}`)).toEqual(['02']);
  });

  it('Lỗi theo đúng chuẩn', async () => {
    for (const [params, code] of [
      ['', 'badVerb'], ['verb=Xoa', 'badVerb'], ['verb=Identify&verb=Identify', 'badVerb'], ['verb=toString', 'badVerb'],
      ['verb=Identify&x=1', 'badArgument'], ['verb=ListRecords', 'badArgument'], [`${LIST}&from=hom-nay`, 'badArgument'], [`${LIST}&from=2026-02-30`, 'badArgument'],
      [`${LIST}&from=2026-01-01&until=2026-01-01T00:00:00Z`, 'badArgument'], [`${LIST}&from=2026-02-01&until=2026-01-01`, 'badArgument'], [`${LIST}&set=a&set=b`, 'badArgument'],
      [`${LIST}&resumptionToken=x`, 'badArgument'], ['verb=ListRecords&resumptionToken=x', 'badResumptionToken'], ['verb=ListSets&resumptionToken=x', 'badResumptionToken'],
      ['verb=ListRecords&metadataPrefix=marc21', 'cannotDisseminateFormat'], [`${LIST}&from=2090-01-01`, 'noRecordsMatch'], [`${LIST}&set=khong-co`, 'noRecordsMatch'],
      ['verb=GetRecord&metadataPrefix=oai_dc&identifier=oai:x:1/2', 'idDoesNotExist'], ['verb=ListMetadataFormats&identifier=x', 'idDoesNotExist'],
    ] as const) expect(errorOf(await ask(school, params)), params).toBe(code);
    expect(await ask(school, 'verb=Identify&x=%22%3E%3Cb')).not.toMatch(/<request [^>]/);
  });

  it('Identify, ListSets, ListMetadataFormats, GetRecord', async () => {
    const identify = await ask(school, 'verb=Identify');
    expect(identify).toContain(`<baseURL>${server(school)}/oai/request</baseURL>`);
    expect(identify).toContain('<earliestDatestamp>2026-03-01T10:00:00Z</earliestDatestamp><deletedRecord>persistent</deletedRecord><granularity>YYYY-MM-DDThh:mm:ssZ</granularity>');
    expect(await ask(school, 'verb=ListSets')).toContain(`<set><setSpec>col_${shelf}</setSpec><setName>Luận văn &amp; khoá luận</setName></set>`);
    expect(await ask(school, 'verb=ListMetadataFormats')).toContain('<metadataPrefix>oai_dc</metadataPrefix>');
    const [one, , gone] = headers(await ask(school, LIST));
    expect(await ask(school, `verb=GetRecord&metadataPrefix=oai_dc&identifier=${one!.id}`)).toContain('<dc:title>Một');
    expect(headers(await ask(school, `verb=GetRecord&metadataPrefix=oai_dc&identifier=${gone!.id}`))[0]!.deleted).toBe(true);
    // Bên thu thập cầm định danh của trường này đi hỏi trường khác.
    expect(errorOf(await ask(a, `verb=GetRecord&metadataPrefix=oai_dc&identifier=${one!.id}`))).toBe('idDoesNotExist');
  });

  it('Sửa tác giả, thêm tệp, đổi quyền đều làm datestamp mới', async () => {
    const touched = async (text: string, values: unknown[]) => {
      await admin.query(`UPDATE catalog.instance SET updated_at = '2026-03-01T10:00:00Z' WHERE id = $1`, [ids[0]]);
      await admin.query(text, values);
      return (await admin.query(`SELECT updated_at > now() - interval '1 minute' AS yes FROM catalog.instance WHERE id = $1`, [ids[0]])).rows[0].yes;
    };
    expect(await touched(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, 1, 'x')`, [school.id, ids[0]])).toBe(true);
    const object = await addFile(school, ids[0]!, { level: 'closed' });
    expect(await touched(`UPDATE access.policy SET level = 'open' WHERE digital_object_id = $1`, [object])).toBe(true);
    expect(await touched(`UPDATE repository.file SET fixity_checked_at = now() WHERE digital_object_id = $1`, [object])).toBe(false);
    await admin.query(`UPDATE catalog.instance SET updated_at = '2026-03-01T10:00:00.654321Z' WHERE id = $1`, [ids[0]]);
  });

  it('Kho lớn: đi hết bằng resumptionToken, không lặp không sót, kể cả nhiều bản ghi trùng thời điểm và có người đang sửa', async () => {
    const big = await createSchool(admin, 'dsl');
    await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [big.id, `${prefixes.get(a.id)}78`]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'repo', true, now())`, [kho(big), big.id]);
    await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at, updated_at)
      SELECT $1, 'book', 'Cuốn ' || n, 'public', now(), '2026-01-01T00:00:00Z' FROM generate_series(1, 2499) n`, [big.id]);
    await admin.query('ANALYZE catalog.instance'); // như autovacuum đã chạy; thiếu thì PostgreSQL chọn kế hoạch dở
    await fillHandles(big);
    await admin.query(`UPDATE catalog.instance SET updated_at = '2026-01-01T00:00:00Z' WHERE tenant_id = $1`, [big.id]);
    await admin.query('ANALYZE catalog.instance, catalog.identifier');
    const seen: string[] = [];
    const sizes: number[] = [];
    for (let next = LIST; next; ) {
      const body = await ask(big, next);
      const page = headers(body).map(({ id }) => id);
      sizes.push(page.length);
      seen.push(...page);
      const token = /<resumptionToken cursor="(\d+)">([^<]*)</.exec(body)!;
      expect(Number(token[1])).toBe(seen.length - page.length);
      next = token[2] ? `verb=ListRecords&resumptionToken=${encodeURIComponent(token[2])}` : '';
      if (sizes.length === 1) await admin.query(`UPDATE catalog.instance SET title = 'Vừa sửa', updated_at = now() WHERE id = $1`, [big.instanceId]);
    }
    expect(sizes.slice(0, 2)).toEqual([1000, 1000]);
    expect(new Set(seen).size).toBe(2500);
    expect(seen.length).toBeLessThanOrEqual(2501); // cuốn vừa sửa được phép xuất hiện lại, với nội dung mới
  }, 60_000);

  it('Trang dừng sớm khi quá 10 MB', async () => {
    const heavy = await createSchool(admin, 'dsh');
    await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [heavy.id, `${prefixes.get(a.id)}79`]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'repo', true, now())`, [kho(heavy), heavy.id]);
    await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at, abstract)
      SELECT $1, 'book', 'Nặng ' || n, 'public', now(), jsonb_build_object('vi', repeat('x', 3000000)) FROM generate_series(1, 5) n`, [heavy.id]);
    await fillHandles(heavy);
    const body = await ask(heavy, LIST);
    expect(Buffer.byteLength(body)).toBeLessThan(10.1 * 1024 * 1024);
    const rest = await ask(heavy, `verb=ListRecords&resumptionToken=${/<resumptionToken cursor="0">([^<]+)</.exec(body)![1]}`);
    expect(headers(body).length + headers(rest).length).toBe(6);
  });
});

it('/.well-known/unilib giới thiệu hai giao diện, chỉ khi trường đã mở kho', async () => {
  const { interfaces } = await json(a, '/.well-known/unilib');
  expect(interfaces.dspace.url).toBe(`${server(a)}/api`);
  expect((await get(a, interfaces.dspace.path)).statusCode).toBe(200);
  expect((await get(a, `${interfaces.oai.path}?verb=Identify`)).statusCode).toBe(200);
  const none = (await app.inject({ url: '/.well-known/unilib', headers: { host: empty.host } })).json();
  expect(Object.keys(none.interfaces)).toEqual(['api', 'search', 'openapi', 'webhook']); // openapi và webhook chỉ thêm (đợt D); dspace và oai vẫn không có
});
