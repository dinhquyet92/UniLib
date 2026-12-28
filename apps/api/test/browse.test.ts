import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

// Duyệt kho (docs/dac-ta/repo-chuan-duyet-kho.md), với PostgreSQL thật. Không cần OpenSearch.
let admin: pg.Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;

const get = (school: School, path: string, headers: Record<string, string> = {}) =>
  app.inject({ url: path, headers: { host: school.host, ...headers } });
const json = async (school: School, path: string) => {
  const reply = await get(school, path);
  expect(reply.statusCode, `${path}: ${reply.body}`).toBe(200);
  return reply.json();
};

interface Doc { id: string; title: string }
let minute = 0;
async function add(school: School, title: string, more: { visibility?: string; year?: number | null; authors?: string[]; authority?: string; collection?: string; subject?: string } = {}): Promise<Doc> {
  const visibility = more.visibility ?? 'public';
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at, published_year)
     VALUES ($1, 'book', $2, $3, CASE WHEN $3 <> 'staff' THEN now() END, $4) RETURNING id`,
    [school.id, title, visibility, more.year === undefined ? 2020 : more.year]);
  const id: string = rows[0].id;
  for (const [i, name] of (more.authors ?? []).entries())
    await admin.query(
      'INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, authority_id) VALUES ($1, $2, $3, $4, $5)',
      [school.id, id, i, name, i === 0 ? more.authority ?? null : null]);
  if (more.collection) await admin.query('INSERT INTO catalog.instance_collection VALUES ($1, $2, $3)', [school.id, id, more.collection]);
  if (more.subject) await admin.query('INSERT INTO catalog.instance_subject VALUES ($1, $2, $3)', [school.id, id, more.subject]);
  minute++;
  return { id, title };
}
const authority = async (school: School, kind: string, label: string): Promise<string> =>
  (await admin.query('INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, $2, $3) RETURNING id', [school.id, kind, label])).rows[0].id;
const collection = async (school: School, code: string, parent?: string): Promise<string> =>
  (await admin.query(
    `INSERT INTO catalog.collection (tenant_id, code, name, parent_id) VALUES ($1, $2, jsonb_build_object('vi', $2::text), $3) RETURNING id`,
    [school.id, code, parent ?? null])).rows[0].id;

/** Đi hết một danh sách theo con trỏ; trả mọi dòng theo thứ tự và số trang. */
async function walk(school: School, path: string, limit: number, each?: (page: number) => Promise<void>) {
  const all: any[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const body: { items: any[]; nextCursor: string | null } = await json(school, `${path}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    all.push(...body.items);
    cursor = body.nextCursor;
    pages++;
    if (each) await each(pages);
    expect(pages).toBeLessThan(200);
  } while (cursor);
  return { all, pages };
}

const docs: Doc[] = [];
let tree: { root: string; child: string; grand: string; empty: string; other: string };
let publicInSubtree: Doc[];

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'bra');
  b = await createSchool(admin, 'brb');
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '6';
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  // 23 tài liệu công khai, mỗi tài liệu một tác giả ngoài hai tác giả trùng tên và một tác giả có authority.
  const person = await authority(a, 'person', 'Lê Thị Chuẩn');
  const subject = await authority(a, 'subject', 'Đại số');
  const emptySubject = await authority(a, 'subject', 'Chủ đề trống');
  await add(a, 'Đại số tuyến tính', { authors: ['Lê Thị Chuẩn'], authority: person, subject, year: 2019 });
  await add(a, 'Đại số đại cương', { authors: ['Le Thi Chuan'], authority: person, subject, year: 2019 });
  await add(a, 'Giải tích 1', { authors: ['Nguyễn Văn Á'], year: 2021 });
  await add(a, 'Giải tích 2', { authors: ['NGUYEN VAN A'], year: 2021 });
  await add(a, 'Bản nháp không công khai', { visibility: 'staff', authors: ['Tác giả ẩn'], subject: emptySubject, year: 2022 });
  await add(a, 'Đã gỡ', { visibility: 'withdrawn', authors: ['Tác giả ẩn'], subject: emptySubject, year: 2022 });
  await add(a, 'Không rõ năm', { authors: ['Vô Danh'], year: null });
  for (let n = 1; n <= 16; n++) docs.push(await add(a, `Tài liệu số ${String(n).padStart(2, '0')}`, { authors: [`Tác giả ${String.fromCharCode(96 + n)}`], year: 2000 + (n % 4) }));
  await add(b, 'Sách riêng của trường B', { authors: ['Tác giả bên B'], year: 2020 });
  await collection(b, 'chi-b');

  const root = await collection(a, 'goc');
  const child = await collection(a, 'con', root);
  const grand = await collection(a, 'chau', child);
  const empty = await collection(a, 'rong', root);
  const other = await collection(a, 'khac');
  const inRoot = await add(a, 'Trong gốc', { collection: root });
  const inChild = await add(a, 'Trong con', { collection: child });
  const inGrand1 = await add(a, 'Trong cháu', { collection: grand });
  const inBoth = await add(a, 'Vừa con vừa cháu', { collection: grand });
  await admin.query('INSERT INTO catalog.instance_collection VALUES ($1, $2, $3)', [a.id, inBoth.id, child]);
  await add(a, 'Nháp trong cháu', { collection: grand, visibility: 'staff' });
  await add(a, 'Chỗ khác', { collection: other });
  tree = { root, child, grand, empty, other };
  publicInSubtree = [inRoot, inChild, inGrand1, inBoth];
}, 60_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('Tác giả', () => {
  it('đi hết danh sách bằng con trỏ: không lặp, không sót, theo thứ tự khoá tên', async () => {
    const whole = (await walk(a, '/v1/browse/authors', 100)).all;
    const paged = await walk(a, '/v1/browse/authors', 3);
    expect(paged.pages).toBeGreaterThan(3);
    expect(paged.all).toEqual(whole);
    const keys = whole.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(whole.map((entry) => entry.label)).not.toContain('Tác giả ẩn');
  });

  it('gộp tên viết khác dấu và hoa thường; authority gộp theo người; chỉ đếm tài liệu công khai', async () => {
    const { all } = await walk(a, '/v1/browse/authors', 100);
    const nguyen = all.filter((entry) => entry.key === 'n:nguyen van a');
    expect(nguyen).toHaveLength(1);
    expect(nguyen[0].count).toBe(2);
    const lê = all.filter((entry) => entry.key.startsWith('a:'));
    expect(lê).toHaveLength(1);
    expect(lê[0]).toMatchObject({ label: 'Lê Thị Chuẩn', count: 2 });
  });

  it('lọc theo chữ đầu, "0-9" và "khac"', async () => {
    const t = (await json(a, '/v1/browse/authors?from=t&limit=100')).items.map((e: { label: string }) => e.label);
    expect(t.length).toBe(16);
    expect(t.every((label: string) => label.startsWith('T'))).toBe(true);
    expect((await json(a, '/v1/browse/authors?from=v')).items.map((e: { label: string }) => e.label)).toEqual(['Vô Danh']);
    expect((await json(a, '/v1/browse/authors?from=0-9')).items).toEqual([]);
    expect((await get(a, '/v1/browse/authors?from=%3F')).statusCode).toBe(400);
  });

  it('tài liệu của một tác giả, mới trước, theo cursor, gồm cả hai cách viết', async () => {
    const { items, label } = await json(a, '/v1/browse/authors/n:nguyen%20van%20a/items');
    expect(['Nguyễn Văn Á', 'NGUYEN VAN A']).toContain(label);
    expect(items.map((card: Doc) => card.title).sort()).toEqual(['Giải tích 1', 'Giải tích 2']);
    const { items: byAuthority } = await json(a, `/v1/browse/authors/${encodeURIComponent((await json(a, '/v1/browse/authors?from=l')).items[0].key)}/items`);
    expect(byAuthority).toHaveLength(2);
    const all = await walk(a, '/v1/browse/authors/n:nguyen%20van%20a/items', 1);
    expect(all.pages).toBe(2);
  });

  it('tác giả chỉ có tài liệu chưa công khai, hoặc khoá lạ: 404', async () => {
    expect((await get(a, '/v1/browse/authors/n:tac%20gia%20an/items')).statusCode).toBe(404);
    expect((await get(a, '/v1/browse/authors/xyz/items')).statusCode).toBe(404);
  });
});

describe('Chủ đề, nhan đề, năm', () => {
  it('chủ đề: chỉ chủ đề có tài liệu công khai, kèm số đếm; tài liệu của chủ đề', async () => {
    const { items } = await json(a, '/v1/browse/subjects');
    expect(items.map((e: { label: string }) => e.label)).toEqual(['Đại số']);
    expect(items[0].count).toBe(2);
    const subject = await json(a, `/v1/browse/subjects/${items[0].authorityId}/items`);
    expect(subject.items).toHaveLength(2);
    expect(subject.label).toBe('Đại số');
    expect((await get(a, '/v1/browse/subjects/00000000-0000-0000-0000-000000000000/items')).statusCode).toBe(404);
    expect((await get(a, '/v1/browse/subjects/khong-phai-uuid/items')).statusCode).toBe(400);
  });

  it('nhan đề: theo khoá nhan đề, cursor không lặp không sót, chỉ công khai', async () => {
    const whole = (await walk(a, '/v1/browse/titles', 100)).all.map((card: Doc) => card.title);
    const paged = await walk(a, '/v1/browse/titles', 4);
    expect(paged.all.map((card: Doc) => card.title)).toEqual(whole);
    expect(new Set(paged.all.map((card: Doc) => card.id)).size).toBe(whole.length);
    expect(whole).not.toContain('Bản nháp không công khai');
    expect(whole).not.toContain('Đã gỡ');
    const keys = whole.map((title: string) => title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd'));
    expect(keys).toEqual([...keys].sort());
    const g = await json(a, '/v1/browse/titles?from=g');
    expect(g.items.map((card: Doc) => card.title).sort()).toEqual(['Giải tích 1', 'Giải tích 2']);
  });

  it('chèn thêm tài liệu giữa chừng không làm lặp hay sót những tài liệu đã có', async () => {
    const before = (await walk(a, '/v1/browse/titles', 100)).all.map((card: Doc) => card.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let inserted = false;
    do {
      const body: { items: Doc[]; nextCursor: string | null } = await json(a, `/v1/browse/titles?limit=5${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...body.items.map((card) => card.id));
      cursor = body.nextCursor;
      if (!inserted) {
        inserted = true;
        await add(a, 'Aaa chèn trước điểm đang đứng'); // khoá nhỏ hơn con trỏ: trang sau không thấy
        await add(a, 'Zzz chèn sau điểm đang đứng'); // khoá lớn hơn: trang sau thấy một lần
      }
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.filter((id) => before.includes(id))).toEqual(before);
    expect(seen.length).toBe(before.length + 1);
  });

  it('năm: danh sách kèm số lượng, không rõ năm cuối; tài liệu theo năm và cursor', async () => {
    const { items } = await json(a, '/v1/browse/years');
    const years = items.map((e: { year: number | null }) => e.year);
    expect(years.at(-1)).toBeNull();
    expect(years.slice(0, -1)).toEqual([...years.slice(0, -1)].sort((x: number, y: number) => y - x));
    expect(items.find((e: { year: number }) => e.year === 2019).count).toBe(2);
    expect(items.find((e: { year: number }) => e.year === 2022)).toBeUndefined(); // chỉ có bản nháp và đã gỡ
    const y2021 = await json(a, '/v1/browse/dates?year=2021');
    expect(y2021.items.map((card: Doc) => card.title).sort()).toEqual(['Giải tích 1', 'Giải tích 2']);
    const unknown = await json(a, '/v1/browse/dates?year=unknown');
    expect(unknown.items.map((card: Doc) => card.title).sort()).toEqual(['Không rõ năm', `Sách của ${a.slug}`].sort()); // cả tài liệu mẫu của createSchool
    const whole = (await walk(a, '/v1/browse/dates', 100)).all.map((card: Doc) => card.id);
    const paged = (await walk(a, '/v1/browse/dates', 3)).all.map((card: Doc) => card.id);
    expect(paged).toEqual(whole);
    expect(new Set(paged).size).toBe(paged.length);
    expect(whole.slice(-2).sort()).toEqual(unknown.items.map((card: Doc) => card.id).sort());
    expect((await get(a, '/v1/browse/dates?year=abc')).statusCode).toBe(400);
  });
});

describe('Bộ sưu tập', () => {
  it('cây kèm số tài liệu trực tiếp và gồm bộ con (mỗi tài liệu một lần, không tính bản nháp)', async () => {
    const { items } = await json(a, '/v1/collections');
    const byCode = new Map(items.map((node: { code: string }) => [node.code, node]));
    expect(byCode.get('goc')).toMatchObject({ parentId: null, count: 1, countTotal: 4 });
    expect(byCode.get('con')).toMatchObject({ parentId: tree.root, count: 2, countTotal: 3 });
    expect(byCode.get('chau')).toMatchObject({ parentId: tree.child, count: 2, countTotal: 2 });
    expect(byCode.get('rong')).toMatchObject({ count: 0, countTotal: 0 });
    expect(byCode.has('chi-b')).toBe(false);
  });

  it('một bộ sưu tập: tổ tiên, bộ con, tài liệu gồm bộ con, theo cursor', async () => {
    const root = await json(a, `/v1/collections/${tree.root}`);
    expect(root.ancestors).toEqual([]);
    expect(root.children.map((node: { code: string }) => node.code).sort()).toEqual(['con', 'rong']);
    expect(root.items.map((card: Doc) => card.id).sort()).toEqual(publicInSubtree.map(({ id }) => id).sort());
    const grand = await json(a, `/v1/collections/${tree.grand}`);
    expect(grand.ancestors.map((node: { code: string }) => node.code)).toEqual(['goc', 'con']);
    expect(grand.children).toEqual([]);
    expect(grand.items.map((card: Doc) => card.title).sort()).toEqual(['Trong cháu', 'Vừa con vừa cháu']);
    const paged = await walk(a, `/v1/collections/${tree.root}`, 1);
    expect(paged.pages).toBe(4);
    expect(paged.all.map((card: Doc) => card.id)).toEqual(root.items.map((card: Doc) => card.id));
    const empty = await json(a, `/v1/collections/${tree.empty}`);
    expect(empty.items).toEqual([]);
    expect(empty.nextCursor).toBeNull();
  });

  it('id lạ, id của trường khác: 404', async () => {
    const { rows } = await admin.query(`SELECT id FROM catalog.collection WHERE tenant_id = $1`, [b.id]);
    expect((await get(a, `/v1/collections/${rows[0].id}`)).statusCode).toBe(404);
    expect((await get(a, '/v1/collections/00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
    expect((await get(a, '/v1/collections/khong-phai-uuid')).statusCode).toBe(400);
  });
});

describe('Chung', () => {
  it('không lẫn trường: mọi danh sách chỉ có dữ liệu của trường mình', async () => {
    const authors = (await json(b, '/v1/browse/authors')).items.map((e: { label: string }) => e.label);
    expect(authors).toEqual(['Tác giả bên B']);
    const titles = (await walk(b, '/v1/browse/titles', 100)).all.map((card: Doc) => card.title);
    expect(titles.sort()).toEqual(['Sách riêng của trường B', `Sách của ${b.slug}`].sort());
    expect((await json(b, '/v1/browse/subjects')).items).toEqual([]);
    expect((await json(b, '/v1/collections')).items.map((node: { code: string }) => node.code)).toEqual(['chi-b']);
    const aTitles = (await walk(a, '/v1/browse/titles', 100)).all.map((card: Doc) => card.title);
    expect(aTitles).not.toContain('Sách riêng của trường B');
  });

  it('con trỏ hỏng, tham số sai: 400; limit tối đa 100', async () => {
    for (const path of [
      '/v1/browse/titles?cursor=@@@', '/v1/browse/titles?cursor=e30', '/v1/browse/authors?cursor=WyJhIl0',
      '/v1/browse/titles?limit=0', '/v1/browse/titles?limit=abc', '/v1/browse/titles?limit=1&limit=2',
      `/v1/browse/titles?cursor=${Buffer.from(JSON.stringify(['a', 'không phải uuid'])).toString('base64url')}`,
    ]) expect((await get(a, path)).statusCode, path).toBe(400);
    expect((await json(a, '/v1/browse/titles?limit=1000')).items.length).toBeLessThanOrEqual(100);
  });

  it('Cache-Control và ETag; If-None-Match khớp thì 304 không thân', async () => {
    const first = await get(a, '/v1/collections');
    expect(first.headers['cache-control']).toBe('public, max-age=60');
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[\w-]+"$/);
    const again = await get(a, '/v1/collections', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect(again.headers.etag).toBe(etag);
    expect((await get(a, '/v1/collections', { 'if-none-match': '"khac"' })).statusCode).toBe(200);
  });

  it('không cần đăng nhập, không lộ trường nội bộ trong thẻ tài liệu', async () => {
    const { items } = await json(a, '/v1/browse/titles?limit=1');
    expect(Object.keys(items[0]).sort()).toEqual(['abstract', 'authors', 'id', 'kind', 'language', 'publishedYear', 'subtitle', 'title']);
  });
});
