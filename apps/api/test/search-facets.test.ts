import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createPool } from '../src/database/pool.js';
import { Indexer, SearchService } from '../src/modules/discovery/public.js';
import { INDEX_BODY, INDEX_SCHEMA } from '../src/modules/discovery/instance-index.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { createSchool, type School } from './schools.js';

// Facets tác giả, chủ đề, bộ sưu tập ở Tìm kiếm (docs/dac-ta/repo-chuan-facets.md), với PostgreSQL và OpenSearch thật.
const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';

let admin: pg.Pool;
let app: NestFastifyApplication;
let indexer: Indexer;
let runner: TenantRunner;
let worker: Pool;
let a: School;
let b: School;

interface Entry { key: string; label: string; count: number }
const ids = new Map<string, string>();
const keyOf = (name: string): string => ids.get(name) as string;

const opensearch = (method: string, path: string, body?: object) =>
  fetch(OPENSEARCH + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
async function sync(school: School) {
  await runner.runFor(school.id, async () => {
    while ((await indexer.drain()) > 0);
  });
  await opensearch('POST', `/${school.slug}-instance/_refresh`);
}
const get = async (school: School, query: string) => {
  const reply = await app.inject({ url: `/v1/search?${query}`, headers: { host: school.host } });
  expect(reply.statusCode, reply.body).toBe(200);
  return reply.json();
};
const labels = (list: Entry[]) => list.map(({ label }) => label);
const countOf = (list: Entry[], key: string) => list.find((entry) => entry.key === key)?.count;

async function person(school: School, label: string): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'person', $2) RETURNING id`, [school.id, label]);
  return rows[0].id;
}
async function subject(school: School, label: string): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'subject', $2) RETURNING id`, [school.id, label]);
  return rows[0].id;
}
async function shelf(school: School, code: string, name: string, parent: string | null = null): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.collection (tenant_id, parent_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
    [school.id, parent, code, { vi: name }]);
  return rows[0].id;
}
interface Book {
  title: string; visibility?: string; authority?: string[]; plain?: string[]; subjects?: string[]; shelves?: string[];
}
async function add(school: School, book: Book): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, published_year, language, visibility, first_public_at)
     VALUES ($1, 'book', $2, 2020, 'vi', $3, now()) RETURNING id`, [school.id, book.title, book.visibility ?? 'public']);
  const id: string = rows[0].id;
  let position = 0;
  for (const authority of book.authority ?? []) {
    await admin.query(
      `INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, authority_id)
       SELECT $1, $2, $3, label, id FROM catalog.authority WHERE id = $4`, [school.id, id, position++, authority]);
  }
  for (const name of book.plain ?? []) {
    await admin.query(
      `INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)`,
      [school.id, id, position++, name]);
  }
  for (const authority of book.subjects ?? []) {
    await admin.query(`INSERT INTO catalog.instance_subject (tenant_id, instance_id, authority_id) VALUES ($1, $2, $3)`, [school.id, id, authority]);
  }
  for (const collection of book.shelves ?? []) {
    await admin.query(`INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3)`, [school.id, id, collection]);
  }
  return id;
}
/** Mở địa chỉ kho kiểu DSpace cho trường: cần tiền tố handle và tên miền `repo`. */
let serial = 0;
async function openRepo(school: School) {
  await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [school.id, `20.500.${Date.now() % 1_000_000}${serial++}`]);
  await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'repo', true, now())`, [`kho.${school.host}`, school.id]);
}
const nameKey = async (name: string): Promise<string> => (await admin.query('SELECT catalog.title_key($1) AS k', [name])).rows[0].k;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '3', OPENSEARCH_URL: OPENSEARCH });
  a = await createSchool(admin, 'fa');
  b = await createSchool(admin, 'fb');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  indexer = app.get(Indexer);
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));

  await openRepo(a);
  const one = await person(a, 'Lê Văn Một');
  const [s1, s2, secret] = [await subject(a, 'Toán rời rạc'), await subject(a, 'Vật lý'), await subject(a, 'Đề tài mật')];
  const root = await shelf(a, 'goc', 'Luận văn');
  const child = await shelf(a, 'con', 'Luận văn CNTT', root);
  const grand = await shelf(a, 'chau', 'Luận văn AI', child);
  const unrelated = await shelf(a, 'khac', 'Giáo trình');
  const hidden = await person(a, 'Ẩn Danh');
  Object.entries({ one, s1, s2, secret, root, child, grand, unrelated, hidden }).forEach(([name, id]) => ids.set(name, id));

  await add(a, { title: 'Sách một', authority: [one], subjects: [s1], shelves: [grand] });
  await add(a, { title: 'Sách hai', authority: [one], plain: ['Trần Hai'], subjects: [s1], shelves: [child] });
  await add(a, { title: 'Sách ba', plain: ['Trần Hai'], subjects: [s2], shelves: [root] });
  await add(a, { title: 'Sách bốn', plain: ['Phạm Bốn'], shelves: [unrelated] });
  await add(a, { title: 'Sách nội bộ', visibility: 'staff', authority: [hidden], subjects: [secret] });
  // 25 tác giả chỉ có tên, mỗi người một tài liệu chung: để kiểm giới hạn 20 mục.
  const crowd: string[] = [];
  for (let i = 0; i < 25; i++) crowd.push(`Tập thể ${String(i).padStart(2, '0')}`);
  await add(a, { title: 'Tuyển tập', plain: crowd });
  await add(b, { title: 'Sách trường B', plain: ['Trần Hai'] });
  ids.set('hai', `n:${await nameKey('Trần Hai')}`);
  ids.set('bon', `n:${await nameKey('Phạm Bốn')}`);
  ids.set('tap24', `n:${await nameKey('Tập thể 24')}`);
  ids.set('an', `a:${hidden}`);
  await sync(a);
  await sync(b);
}, 60_000);
afterAll(async () => {
  for (const { slug } of [a, b]) {
    const names = Object.keys(await (await opensearch('GET', `/${slug}-instance-v*/_alias`)).json());
    for (const name of names) await opensearch('DELETE', `/${name}`);
  }
  await app?.close();
  await worker?.end();
  await admin?.end();
  delete process.env.OPENSEARCH_URL;
});

describe('Facets tác giả, chủ đề, bộ sưu tập', () => {
  it('Đếm đúng; khoá khớp khoá của Duyệt kho; nhãn đọc từ PostgreSQL', async () => {
    const { facets } = await get(a, 'q=');
    const one = `a:${keyOf('one')}`;
    expect(countOf(facets.authors, one)).toBe(2);
    expect(countOf(facets.authors, keyOf('hai'))).toBe(2);
    expect(countOf(facets.authors, keyOf('bon'))).toBe(1);
    expect(labels(facets.authors).slice(0, 2).sort()).toEqual(['Lê Văn Một', 'Trần Hai']);
    expect(facets.authors).toHaveLength(20); // 20 mục đầu, dù có hơn 30 tác giả
    expect(facets.subjects).toEqual([
      { key: keyOf('s1'), label: 'Toán rời rạc', count: 2 },
      { key: keyOf('s2'), label: 'Vật lý', count: 1 },
    ]);
    // Bộ sưu tập tính cả bộ con: gốc 3, con 2, cháu 1.
    expect(countOf(facets.collections, keyOf('root'))).toBe(3);
    expect(countOf(facets.collections, keyOf('child'))).toBe(2);
    expect(countOf(facets.collections, keyOf('grand'))).toBe(1);
    expect(countOf(facets.collections, keyOf('unrelated'))).toBe(1);
    // Tài liệu không công khai: tên tác giả, chủ đề không ra ở đâu cả.
    expect(JSON.stringify(facets)).not.toMatch(/Ẩn Danh|Đề tài mật/);
    // Mọi khoá đều dẫn được sang trang duyệt tương ứng.
    for (const { key } of facets.authors.slice(0, 3)) {
      expect((await app.inject({ url: `/v1/browse/authors/${encodeURIComponent(key)}/items`, headers: { host: a.host } })).statusCode).toBe(200);
    }
    for (const { key } of facets.subjects) {
      expect((await app.inject({ url: `/v1/browse/subjects/${key}/items`, headers: { host: a.host } })).statusCode).toBe(200);
    }
    for (const { key } of facets.collections) {
      expect((await app.inject({ url: `/v1/collections/${key}`, headers: { host: a.host } })).statusCode).toBe(200);
    }
  });

  it('Chọn một mục thì ra đúng số đã ghi bên cạnh', async () => {
    const { facets } = await get(a, 'q=');
    for (const [name, param, list] of [['authors', 'author', facets.authors], ['subjects', 'subject', facets.subjects], ['collections', 'collection', facets.collections]] as const) {
      for (const { key, count } of (list as Entry[]).slice(0, 4)) {
        expect((await get(a, `${param}=${encodeURIComponent(key)}`)).total, `${name} ${key}`).toBe(count);
      }
    }
    expect((await get(a, `collection=${keyOf('root')}`)).total).toBe(3); // gồm bộ con
  });

  it('Số đếm theo các bộ lọc KHÁC: chọn trong nhóm không làm mất mục khác của nhóm', async () => {
    const all = (await get(a, 'q=')).facets;
    const picked = (await get(a, `subject=${keyOf('s1')}`)).facets;
    expect(picked.subjects).toEqual(all.subjects); // chọn chủ đề không đổi số của chính nhóm chủ đề
    expect(countOf(picked.authors, keyOf('hai'))).toBe(1); // nhưng nhóm tác giả co lại theo chủ đề
    expect(countOf(picked.authors, keyOf('bon'))).toBeUndefined();
    const two = await get(a, `author=${encodeURIComponent(keyOf('hai'))}&author=a:${keyOf('one')}`);
    expect(two.total).toBe(3); // cùng nhóm: hợp, khác nhóm: giao
    expect((await get(a, `author=${encodeURIComponent(keyOf('hai'))}&subject=${keyOf('s1')}`)).total).toBe(1);
  });

  it('Mục đang chọn luôn hiện, kể cả số 0 hay ngoài 20 mục đầu', async () => {
    const zero = await get(a, `author=a:${keyOf('one')}&subject=${keyOf('s2')}`);
    expect(zero.total).toBe(0);
    expect(zero.facets.authors[0]).toEqual({ key: `a:${keyOf('one')}`, label: 'Lê Văn Một', count: 0 }); // mục chọn lên đầu
    expect(countOf(zero.facets.authors, keyOf('hai'))).toBe(1); // mục khác đếm theo chủ đề đang chọn
    expect(zero.facets.subjects.map(({ key }: Entry) => key)).toContain(keyOf('s2'));
    const far = await get(a, `author=${encodeURIComponent(keyOf('tap24'))}`);
    expect(far.total).toBe(1);
    expect(far.facets.authors[0]).toMatchObject({ key: keyOf('tap24'), label: 'Tập thể 24', count: 1 });
  });

  it('Khoá không có tài liệu công khai: lọc ra rỗng, không lộ tên, không báo lỗi', async () => {
    const reply = await get(a, `author=${encodeURIComponent(keyOf('an'))}&subject=${keyOf('secret')}&collection=00000000-0000-0000-0000-000000000000`);
    expect(reply.total).toBe(0);
    expect(JSON.stringify(reply.facets)).not.toMatch(/Ẩn Danh|Đề tài mật/);
  });

  it('Trường khác không lẫn vào', async () => {
    const { facets } = await get(b, 'q=');
    expect(facets.authors).toHaveLength(1);
    expect(facets.subjects).toEqual([]);
    expect((await get(b, `collection=${keyOf('root')}`)).total).toBe(0);
  });

  it('Tham số sai bị từ chối; tối đa 10 giá trị', async () => {
    for (const bad of ['author=x', 'author=a:khong-phai-uuid', 'subject=x', 'collection=x', 'collection=' + 'x']) {
      const reply = await app.inject({ url: `/v1/search?${bad}`, headers: { host: a.host } });
      expect(reply.statusCode, bad).toBe(400);
    }
    const eleven = Array.from({ length: 11 }, () => `subject=${keyOf('s1')}`).join('&');
    expect((await app.inject({ url: `/v1/search?${eleven}`, headers: { host: a.host } })).statusCode).toBe(400);
    const ten = Array.from({ length: 10 }, () => `subject=${keyOf('s1')}`).join('&');
    expect((await app.inject({ url: `/v1/search?${ten}`, headers: { host: a.host } })).statusCode).toBe(200);
  });
});

describe('Trường `collections` cũ và chế độ đơn giản', () => {
  const lms = (school: School, query: string) =>
    app.inject({ url: `/server/api/discover/search/objects?${query}`, headers: { host: `kho.${school.host}` } });

  it('`scope` của LMS vẫn là bộ sưu tập gán thẳng, không gồm bộ con', async () => {
    const reply = await lms(a, `scope=${keyOf('child')}`);
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.json()._embedded.searchResult.page.totalElements).toBe(1); // chỉ "Sách hai", không có "Sách một" ở bộ cháu
    const wide = await lms(a, `scope=${keyOf('root')}`);
    expect(wide.json()._embedded.searchResult.page.totalElements).toBe(1);
  });

  it('OpenSearch hỏng: facets là null, tìm vẫn ra, LMS vẫn thấy kết quả', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = app.get(SearchService, { strict: false });
    Object.assign(service, { brokenUntil: Date.now() + 60_000 });
    try {
      const reply = await get(a, `q=sach+hai&author=${encodeURIComponent(keyOf('hai'))}`);
      expect(reply).toMatchObject({ mode: 'simple', facets: null });
      expect(reply.total).toBeGreaterThan(0);
      const viaLms = await lms(a, `scope=${keyOf('child')}`);
      expect(viaLms.json()._embedded.searchResult.page.totalElements).toBe(1);
    } finally {
      Object.assign(service, { brokenUntil: 0 });
      vi.restoreAllMocks();
    }
  });

  it('Chỉ mục còn bản 3 (đang chờ dựng lại): tìm và `scope` vẫn chạy; xong dựng lại thì facets hoạt động', async () => {
    const old = await createSchool(admin, 'fo');
    await openRepo(old);
    const shelfId = await shelf(old, 'cu', 'Bộ cũ');
    await add(old, { title: 'Sách trong chỉ mục cũ', plain: ['Cổ Nhân'], shelves: [shelfId] });
    // Dựng tay một chỉ mục bản 3: thiếu ba trường mới.
    const { authorKeys: _a, subjectKeys: _s, collectionPath: _c, ...properties } = INDEX_BODY.mappings.properties;
    const body = { ...INDEX_BODY, mappings: { ...INDEX_BODY.mappings, _meta: { schema: INDEX_SCHEMA - 1 }, properties } };
    expect((await opensearch('PUT', `/${old.slug}-instance-v1`, body)).ok).toBe(true);
    await opensearch('POST', '/_aliases', { actions: [{ add: { index: `${old.slug}-instance-v1`, alias: `${old.slug}-instance` } }] });
    const { rows } = await admin.query('SELECT id FROM catalog.instance WHERE tenant_id = $1 AND title = $2', [old.id, 'Sách trong chỉ mục cũ']);
    const doc = { id: rows[0].id, title: 'Sách trong chỉ mục cũ', kind: 'book', language: 'vi', collections: [shelfId], digital: false, publicSince: '2020-01-01', authors: [], subjects: [], abstract: [], identifiers: [], ready: [] };
    expect((await opensearch('PUT', `/${old.slug}-instance-v1/_doc/${doc.id}?refresh=true`, doc)).ok).toBe(true);
    try {
      const found = await get(old, 'q=sach+trong');
      expect(found.total).toBe(1);
      expect(found.facets.authors).toEqual([]);
      expect((await get(old, `author=n:xx`)).total).toBe(0); // lọc theo trường chưa có: rỗng, không lỗi
      const scoped = await app.inject({ url: `/server/api/discover/search/objects?scope=${shelfId}`, headers: { host: `kho.${old.host}` } });
      expect(scoped.json()._embedded.searchResult.page.totalElements).toBe(1);
      await sync(old); // worker thấy bản 3 < 4 và dựng lại
      const key = `n:${await nameKey('Cổ Nhân')}`;
      expect((await get(old, `author=${encodeURIComponent(key)}`)).total).toBe(1);
      expect(Object.keys(await (await opensearch('GET', `/${old.slug}-instance-v*/_alias`)).json())).toEqual([`${old.slug}-instance-v2`]);
    } finally {
      for (const name of Object.keys(await (await opensearch('GET', `/${old.slug}-instance-v*/_alias`)).json())) await opensearch('DELETE', `/${name}`);
    }
  });
});
