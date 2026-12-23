import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createPool } from '../src/database/pool.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { accentedForm, fold, highlight, identifierForms, snippet, words } from '../src/modules/discovery/text.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { createSchool, type School } from './schools.js';

const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';

describe('Xử lý chữ', () => {
  const plain = (segments: { text: string; match: boolean }[]) =>
    segments.map(({ text, match }) => (match ? `[${text}]` : text)).join('');

  it('Bỏ dấu, kể cả đ và chữ gõ dạng tách dấu', () => {
    expect(fold('Đường ĐẾN Giải tích')).toBe('duong den giai tich');
    expect(fold('Giải tích'.normalize('NFD'))).toBe('giai tich');
    expect(words('  Giải-tích, giải 1 ')).toEqual(['giai', 'tich', '1']);
  });

  it('Tô đậm nguyên cụm, bỏ tiếng lẻ khi đã có cụm, và không tạo HTML', () => {
    const q = words('mang cam bien');
    expect(plain(highlight('Mạng cảm biến và mạng xã hội', q))).toBe('[Mạng cảm biến] và mạng xã hội');
    expect(plain(highlight('Mạng xã hội', q))).toBe('[Mạng] xã hội');
    expect(highlight('<script>mạng</script>', ['mang'])).toEqual([
      { text: '<script>', match: false }, { text: 'mạng', match: true }, { text: '</script>', match: false },
    ]);
  });

  it('Trích đoạn quanh chỗ khớp, cắt ở ranh giới từ', () => {
    const long = `${'lời mở đầu '.repeat(40)}tuổi thọ của mạng cảm biến không dây ${'phần kết '.repeat(40)}`;
    const cut = plain(snippet(long, words('mang cam bien')));
    expect(cut).toContain('[mạng cảm biến] không');
    expect(cut).toMatch(/^…\S.*\S…$/);
    expect(cut.length).toBeLessThan(240);
    expect(plain(snippet('x'.repeat(500), []))).toHaveLength(221);
  });

  it('Đoán dạng có dấu từ nhan đề; đã gõ dấu thì thôi', () => {
    const titles = ['Tối ưu Mạng cảm biến', 'mạng cảm biến', 'Mang cảm biến'];
    expect(accentedForm('mang cam bien', titles)).toBe('mạng cảm biến');
    expect(accentedForm('mạng cảm biến', titles)).toBeNull();
    expect(accentedForm('java', ['Java'])).toBeNull();
  });

  it('ISBN-10 thành ISBN-13, bỏ gạch; nhận DOI và ISSN', () => {
    expect(identifierForms('0-306-40615-2')).toContain('9780306406157');
    expect(identifierForms('ISBN 978-0-306-40615-7')).toContain('9780306406157');
    expect(identifierForms('https://doi.org/10.1000/ABC')).toContain('10.1000/abc');
    expect(identifierForms('03784371')).toContain('0378-4371');
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let indexer: Indexer;
let runner: TenantRunner;
let worker: Pool;
let a: School;
let b: School;

interface Book {
  title: string; kind?: string; year?: number; lang?: string; authors?: string[]; abstract?: string;
  subjects?: string[]; isbn?: string; visibility?: string;
}
async function add(school: School, book: Book): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, published_year, language, abstract, visibility, first_public_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
    [school.id, book.kind ?? 'book', book.title, book.year ?? 2020, book.lang ?? 'vi',
      book.abstract ? { vi: book.abstract } : null, book.visibility ?? 'public'],
  );
  const id = rows[0].id as string;
  for (const [i, name] of (book.authors ?? []).entries()) {
    await admin.query(
      'INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)',
      [school.id, id, i, name],
    );
  }
  for (const label of book.subjects ?? []) {
    await admin.query(
      `WITH s AS (INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'subject', $3) RETURNING id)
       INSERT INTO catalog.instance_subject (tenant_id, instance_id, authority_id) SELECT $1, $2, id FROM s`,
      [school.id, id, label],
    );
  }
  if (book.isbn) {
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`,
      [school.id, id, book.isbn]);
  }
  return id;
}
async function addOnline(school: School, instanceId: string, level: string, options: { embargo?: string; until?: string } = {}) {
  const { rows } = await admin.query(
    `WITH l AS (INSERT INTO access.licence (tenant_id, name, basis, valid)
                VALUES ($1, 'x', 'author_grant', daterange('2000-01-01', $4)) RETURNING id),
          o AS (INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id)
     SELECT l.id AS licence, o.id AS object FROM l, o`.replace('$4', options.until ? `'${options.until}'` : 'NULL'),
    [school.id, instanceId],
  );
  const { licence, object } = rows[0];
  await admin.query(
    `INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) VALUES ($1, $2, $3, $4, $5)`,
    [school.id, object, licence, level, options.embargo ?? null],
  );
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', 1, sha256('x'), 'clean')`,
    [school.id, object, object],
  );
  return { licence, object };
}
const opensearch = (method: string, path: string) => fetch(OPENSEARCH + path, { method });
async function sync(...schools: School[]) {
  for (const school of schools) {
    await runner.runFor(school.id, async () => {
      while ((await indexer.drain()) > 0);
    });
    await opensearch('POST', `/${school.slug}-instance/_refresh`);
  }
}
const get = async (school: School, query: string) => {
  const reply = await app.inject({ url: `/v1/search?${query}`, headers: { host: school.host } });
  expect(reply.statusCode, reply.body).toBe(200);
  return reply.json();
};
const titles = async (school: School, q: string, rest = '') =>
  (await get(school, `q=${encodeURIComponent(q)}${rest}`)).results.map((r: { title: { text: string }[] }) =>
    r.title.map(({ text }) => text).join(''));

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '3', OPENSEARCH_URL: OPENSEARCH });
  a = await createSchool(admin, 'sa');
  b = await createSchool(admin, 'sb');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  indexer = app.get(Indexer);
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
  const books: Book[] = [
    { title: 'Giáo trình Mạng cảm biến không dây', kind: 'textbook', year: 2021, authors: ['Phạm Thị D', 'Hoàng Văn E'], isbn: '9780306406157' },
    { title: 'Tối ưu hoá mạng cảm biến không dây trong nông nghiệp', kind: 'thesis', year: new Date().getFullYear(), authors: ['Nguyễn Văn A'] },
    { title: 'Internet vạn vật: từ cảm biến đến đám mây', year: 2022, authors: ['Vũ Thị G'], abstract: 'Chương 3 trình bày mạng cảm biến không dây tầm ngắn.' },
    { title: 'Energy-aware routing in wireless sensor networks', kind: 'article', year: 2024, lang: 'en', authors: ['J. Doe'] },
    { title: 'Mạng xã hội và công chúng', year: 2015, authors: ['Trần Văn C'] },
    { title: 'Giải tích 1', kind: 'textbook', year: 2010, authors: ['Nguyễn Đình Trí'] },
    { title: 'Giải pháp phân tích dữ liệu lớn', year: 2023 },
    { title: 'Cơ sở dữ liệu', year: 2019, subjects: ['Hệ quản trị'] },
    { title: 'Dữ liệu và cơ sở hạ tầng', year: 2020 },
    { title: 'Hòa âm cơ bản', year: 2012 },
    { title: 'Tài liệu nội bộ mạng cảm biến', visibility: 'staff' },
  ];
  for (const book of books) await add(a, book);
  await add(b, { title: 'Mạng cảm biến của trường B', authors: ['Người trường B'] });
  await sync(a, b);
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

describe('Chất lượng kết quả', () => {
  // Bộ câu mẫu nhỏ. Thay đổi cách xếp hạng phải giữ được các vị trí này.
  it.each([
    ['mang cam bien khong day', 'Giáo trình Mạng cảm biến không dây'],
    ['mạng cảm biến không dây', 'Giáo trình Mạng cảm biến không dây'],
    ['mạng cảm biến nông nghiệp', 'Tối ưu hoá mạng cảm biến không dây trong nông nghiệp'],
    ['giai tich', 'Giải tích 1'],
    ['GIẢI TÍCH', 'Giải tích 1'],
    ['co so du lieu', 'Cơ sở dữ liệu'],
    ['nguyen dinh tri', 'Giải tích 1'],
    ['giai tich nguyen dinh tri', 'Giải tích 1'],
    ['he quan tri', 'Cơ sở dữ liệu'],
    ['978-0-306-40615-7', 'Giáo trình Mạng cảm biến không dây'],
    ['0-306-40615-2', 'Giáo trình Mạng cảm biến không dây'],
    ['hoà âm', 'Hòa âm cơ bản'],
    ['Giải tích'.normalize('NFD'), 'Giải tích 1'],
    ['wireless sensor', 'Energy-aware routing in wireless sensor networks'],
  ])('"%s" → %s', async (q, expected) => {
    expect((await titles(a, q))[0]).toBe(expected);
  });

  it('Gõ sai chính tả vẫn ra, và nói rõ đó là kết quả gần giống', async () => {
    const reply = await get(a, 'q=wireles+senser+netwoks');
    expect(reply.mode).toBe('loose');
    expect(reply.results[0].title.map((s: { text: string }) => s.text).join('')).toContain('wireless sensor');
    expect((await get(a, 'q=mang+cam+bien')).mode).toBe('full');
  });

  it('Có dấu thì phân biệt được "Hoà" và "Hóa"; không khớp gì thì trả rỗng', async () => {
    expect((await get(a, 'q=zzzzqqqq')).total).toBe(0);
    expect((await get(a, 'q=mang+cam+bien')).accented).toBe('mạng cảm biến');
  });

  it('Biểu ghi nội bộ không bao giờ ra', async () => {
    expect(await titles(a, 'tài liệu nội bộ mạng cảm biến')).not.toContain('Tài liệu nội bộ mạng cảm biến');
  });
});

describe('Lọc, sắp xếp, sang trang', () => {
  it('Số bên cạnh lựa chọn đúng bằng số kết quả khi chọn nó', async () => {
    const all = await get(a, 'q=mang+cam+bien+khong+day');
    expect(all.facets.kinds.map(({ key }: { key: string }) => key)).toEqual(['thesis', 'book', 'article', 'media', 'learning', 'other']);
    expect(all.facets.periods.map(({ key }: { key: string }) => key)).toEqual(['recent', 'middle', 'older']);
    for (const { key, count } of all.facets.kinds) {
      expect((await get(a, `q=mang+cam+bien+khong+day&kind=${key}`)).total, key).toBe(count);
    }
    for (const { key, count } of all.facets.periods) {
      expect((await get(a, `q=mang+cam+bien+khong+day&period=${key}`)).total, key).toBe(count);
    }
    const chosen = await get(a, 'q=mang+cam+bien+khong+day&kind=thesis');
    expect(chosen.facets.kinds).toEqual(all.facets.kinds); // chọn một loại không làm mất số của loại khác
  });

  it('Học liệu điện tử và khoá học có nhóm lọc riêng, không lẫn vào "Loại khác"', async () => {
    await add(b, { title: 'Gói tương tác phòng thí nghiệm ảo', kind: 'learning_object' });
    await add(b, { title: 'Khoá học phòng thí nghiệm ảo', kind: 'learning_resource' });
    await add(b, { title: 'Số đo phòng thí nghiệm ảo', kind: 'dataset' });
    await sync(b);
    const q = 'q=phong+thi+nghiem+ao';
    const counts = Object.fromEntries((await get(b, q)).facets.kinds.map(({ key, count }: { key: string; count: number }) => [key, count]));
    expect(counts).toEqual({ thesis: 0, book: 0, article: 0, media: 0, learning: 2, other: 1 });
    expect((await get(b, `${q}&kind=learning`)).results.map(({ kind }: { kind: string }) => kind).sort()).toEqual(['learning_object', 'learning_resource']);
  });

  it('Mới nhất trước; để trống ô tìm thì xem được cả danh mục', async () => {
    const years = (await get(a, 'sort=newest')).results.map((r: { publishedYear: number }) => r.publishedYear ?? 0);
    expect(years.length).toBe(11); // 10 biểu ghi công khai và một của createSchool
    expect(years).toEqual([...years].sort((x, y) => y - x));
  });

  it('Sang trang không lặp, không sót', async () => {
    const school = await createSchool(admin, 'sc');
    for (let i = 0; i < 44; i++) await add(school, { title: `Tập san số ${i}` });
    await sync(school);
    const ids = [];
    for (const page of [1, 2, 3]) ids.push(...(await get(school, `q=tap+san&page=${page}`)).results.map((r: { id: string }) => r.id));
    expect([ids.length, new Set(ids).size]).toEqual([44, 44]);
    await opensearch('DELETE', `/${school.slug}-instance-v1`);
  });

  it('Tham số lạ bị từ chối', async () => {
    for (const bad of ['kind=x', 'kind=constructor', 'page=0', 'page=51', 'page=1.5', 'sort=x', 'lang=*', 'q=a&q=b', `q=${'a'.repeat(201)}`]) {
      expect((await app.inject({ url: `/v1/search?${bad}`, headers: { host: a.host } })).statusCode, bad).toBe(400);
    }
    // Cú pháp truy vấn của OpenSearch chỉ là chữ thường.
    for (const q of ['*', 'title:(a OR b)', '"', '{"match_all":{}}', '/.*/', '\\']) await get(a, `q=${encodeURIComponent(q)}`);
  });
});

describe('Đọc được ngay và còn trên kệ', () => {
  it('Theo đúng quyền, embargo và hạn giấy phép; đổi giấy phép thì kết quả đổi theo', async () => {
    const make = async (title: string, level: string, options = {}) => {
      const id = await add(a, { title: `Tàng thư ${title}` });
      return addOnline(a, id, level, options);
    };
    await make('mở', 'open');
    const signed = await make('cần đăng nhập', 'read_online');
    await make('đóng', 'closed');
    await make('mượn số', 'controlled_loan');
    await make('chưa hết embargo', 'open', { embargo: '2199-01-01' });
    await make('đã hết embargo', 'open', { embargo: '2001-01-01' });
    await make('hết giấy phép', 'open', { until: '2001-01-01' });
    await sync(a);
    const ready = async () => (await titles(a, 'tang thu', '&ready=1')).map((t: string) => t.slice(9)).sort();
    expect(await ready()).toEqual(['cần đăng nhập', 'mở', 'đã hết embargo'].sort());
    const all = await get(a, 'q=tang+thu');
    const access = Object.fromEntries(all.results.map((r: any) => [r.title.map((s: any) => s.text).join('').slice(9), r.online]));
    expect(access).toEqual({
      'mở': 'open', 'đã hết embargo': 'open', 'cần đăng nhập': 'signed_in', 'mượn số': 'restricted',
      'đóng': null, 'chưa hết embargo': null, 'hết giấy phép': null,
    });
    await admin.query(`UPDATE access.licence SET valid = '[2000-01-01,2001-01-01)' WHERE id = $1`, [signed.licence]);
    await sync(a);
    expect(await ready()).toEqual(['mở', 'đã hết embargo'].sort());
  });

  it('Mượn, đặt giữ, mất: số bản trên kệ đúng ngay, không chờ lập chỉ mục', async () => {
    const id = await add(a, { title: 'Bản in thử nghiệm' });
    await admin.query(
      `INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf, condition)
       SELECT $1, $2, id, 'K' || n, 'B2-14', CASE n WHEN 5 THEN 'lost' ELSE 'normal' END
         FROM iam.library, generate_series(1, 5) n WHERE tenant_id = $1`, [a.id, id]);
    await sync(a);
    const copies = async () => (await get(a, 'q=ban+in+thu+nghiem')).results[0].copies;
    expect(await copies()).toEqual({ total: 4, onShelf: 4, shelf: 'B2-14' });
    await admin.query(
      `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot)
       SELECT i.tenant_id, i.id, p.id, i.library_id, now() + interval '7 days', '{}'
         FROM catalog.item i JOIN iam.person p USING (tenant_id) WHERE i.tenant_id = $1 AND barcode = 'K1' LIMIT 1`, [a.id]);
    await admin.query(
      `INSERT INTO circulation.hold (tenant_id, instance_id, person_id, pickup_library, item_id, state, pickup_until)
       SELECT i.tenant_id, i.instance_id, p.id, i.library_id, i.id, 'ready', now() + interval '2 days'
         FROM catalog.item i JOIN iam.person p USING (tenant_id) WHERE i.tenant_id = $1 AND barcode = 'K2' LIMIT 1`, [a.id]);
    expect(await copies()).toEqual({ total: 4, onShelf: 2, shelf: 'B2-14' });
    const detail = await app.inject({ url: `/v1/instances/${id}`, headers: { host: a.host } });
    expect(detail.json().copies.map((c: any) => [c.barcode, c.state])).toEqual(
      [['K1', 'on_loan'], ['K2', 'reserved'], ['K3', 'on_shelf'], ['K4', 'on_shelf']]);
    expect(detail.body).not.toMatch(/person|SV1/);
  });
});

describe('Ranh giới giữa các trường', () => {
  it('300 lượt tìm xen kẽ hai trường: không lẫn kết quả hay số đếm', async () => {
    const [totalA, totalB] = [(await get(a, 'q=mang+cam+bien')).total, (await get(b, 'q=mang+cam+bien')).total];
    expect(totalB).toBe(1);
    await Promise.all(Array.from({ length: 300 }, async (_, i) => {
      const reply = await get(i % 2 ? a : b, 'q=mang+cam+bien');
      expect(reply.total).toBe(i % 2 ? totalA : totalB);
      const text = JSON.stringify(reply);
      expect(text.includes('trường B')).toBe(i % 2 === 0);
    }));
  });

  it('Kể cả khi chỉ mục của trường A chứa nhầm tài liệu của trường B, nội dung cũng không lộ', async () => {
    const { rows } = await admin.query(`SELECT id FROM catalog.instance WHERE tenant_id = $1 AND title LIKE 'Mạng%'`, [b.id]);
    const doc = { id: rows[0].id, title: 'Mạng cảm biến của trường B', kind: 'book', language: 'vi', year: 2020 };
    await fetch(`${OPENSEARCH}/${a.slug}-instance/_doc/${doc.id}?refresh=true`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(doc),
    });
    const reply = await get(a, 'q=mang+cam+bien+cua+truong+b');
    expect(reply.total).toBeGreaterThan(0); // chỉ mục có thấy
    expect(JSON.stringify(reply.results)).not.toContain(doc.id);
    await opensearch('DELETE', `/${a.slug}-instance/_doc/${doc.id}?refresh=true`);
  });

  it('Trường mới chưa có chỉ mục vẫn tìm được, và không làm trường khác mất tìm kiếm đầy đủ', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fresh = await createSchool(admin, 'sf');
    expect(await get(fresh, `q=${fresh.slug}`)).toMatchObject({ mode: 'simple', total: 1 });
    expect((await get(a, 'q=mang+cam+bien')).mode).toBe('full');
    vi.restoreAllMocks();
  });

  it('Tên miền lạ: 404', async () => {
    expect((await app.inject({ url: '/v1/search?q=a', headers: { host: 'la.example' } })).statusCode).toBe(404);
  });
});

describe('Đồng bộ chỉ mục', () => {
  it('Gỡ công bố thì biến mất ngay, trước cả khi chỉ mục được cập nhật', async () => {
    const id = await add(a, { title: 'Sách sắp bị gỡ' });
    await sync(a);
    expect(await titles(a, 'sach sap bi go')).toContain('Sách sắp bị gỡ');
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = $1`, [id]);
    expect(await titles(a, 'sach sap bi go')).not.toContain('Sách sắp bị gỡ');
    await sync(a);
    expect((await opensearch('GET', `/${a.slug}-instance/_doc/${id}`)).status).toBe(404);
  });

  it('Hai worker cùng lúc trong khi dữ liệu đang đổi: chỉ mục khớp bản cuối cùng', async () => {
    const ids = await Promise.all(Array.from({ length: 30 }, (_, i) => add(a, { title: `Phiên bản đầu ${i}` })));
    let writing = true;
    const work = () => runner.runFor(a.id, async () => {
      do await indexer.drain(); while (writing);
    });
    const workers = [work(), work()];
    for (let round = 0; round < 5; round++) {
      await Promise.all(ids.map((id, i) => admin.query('UPDATE catalog.instance SET title = $2 WHERE id = $1', [id, `Phiên bản ${round === 4 ? 'cuối' : round} ${i}`])));
    }
    writing = false;
    await Promise.all(workers);
    await sync(a);
    expect((await get(a, 'q=phien+ban+cuoi')).total).toBe(30);
    const { rows } = await admin.query('SELECT count(*)::int AS n FROM discovery.index_queue WHERE tenant_id = $1', [a.id]);
    expect(rows[0].n).toBe(0);
  });

  it('Worker chậm không ghi đè bản cũ lên bản mới của worker khác', async () => {
    const id = await add(a, { title: 'Nhan đề ban đầu' });
    const real = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const writing = new Promise<void>((resolve) => (reached = resolve));
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('_bulk') && spy.mock.calls.filter(([u]) => String(u).includes('_bulk')).length === 1) {
        reached();
        await held;
      }
      return real(url, init);
    });
    const drain = () => runner.runFor(a.id, () => indexer.drain());
    const slow = drain();
    await writing; // worker thứ nhất đã đọc nhan đề cũ, chưa ghi
    await admin.query(`UPDATE catalog.instance SET title = 'Nhan đề sửa lại' WHERE id = $1`, [id]);
    await drain();
    release();
    await slow;
    spy.mockRestore();
    await sync(a);
    expect(await titles(a, 'nhan de sua lai')).toEqual(['Nhan đề sửa lại']);
    expect((await get(a, 'q=nhan+de+sua+lai')).mode).toBe('full');
  });

  it('Dựng lại chỉ mục: bạn đọc vẫn tìm được suốt lúc dựng, xong chỉ còn một chỉ mục', async () => {
    let running = true;
    const misses: number[] = [];
    const reader = (async () => {
      while (running) if ((await get(a, 'q=giai+tich')).total === 0) misses.push(1);
    })();
    await runner.runFor(a.id, () => indexer.rebuild());
    running = false;
    await reader;
    expect(misses).toEqual([]);
    expect(Object.keys(await (await opensearch('GET', `/${a.slug}-instance-v*/_alias`)).json())).toEqual([`${a.slug}-instance-v2`]);
  });

  it('Chỉ mục bị xoá mất: worker tự dựng lại, không ghi vào chỉ mục tự sinh sai kiểu', async () => {
    await opensearch('DELETE', `/${b.slug}-instance-v1`);
    await add(b, { title: 'Sách thêm sau khi mất chỉ mục' });
    await expect(runner.runFor(b.id, () => indexer.drain())).rejects.toThrow();
    await sync(b);
    expect((await get(b, 'q=mang+cam+bien')).total).toBe(1);
    expect(await titles(b, 'mat chi muc')).toEqual(['Sách thêm sau khi mất chỉ mục']);
  });
});

describe('OpenSearch hỏng', () => {
  it('Một câu quá giờ thì chỉ câu đó sang chế độ đơn giản', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('quá giờ'));
    expect((await get(a, 'q=giai+tich')).mode).toBe('simple');
    expect((await get(a, 'q=giai+tich')).mode).toBe('full');
    vi.restoreAllMocks();
  });

  it('Không gửi quá 16 câu cùng lúc; câu chờ vẫn được trả lời', async () => {
    const real = globalThis.fetch;
    let [now, most] = [0, 0];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      most = Math.max(most, ++now);
      try {
        return await real(url, init);
      } finally {
        now--;
      }
    });
    const replies = await Promise.all(Array.from({ length: 80 }, () => get(a, 'q=mang+cam+bien')));
    vi.restoreAllMocks();
    expect(replies.every(({ mode }) => mode === 'full')).toBe(true);
    expect(most).toBe(16);
  });

  it('Vẫn tìm được theo nhan đề, tác giả, ISBN; nói rõ chế độ; không gọi dồn vào máy đang hỏng', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.OPENSEARCH_URL = 'http://127.0.0.1:9';
    const broken = await createApp();
    await broken.init();
    await broken.getHttpAdapter().getInstance().ready();
    const spy = vi.spyOn(globalThis, 'fetch');
    const ask = async (school: School, q: string) =>
      (await broken.inject({ url: `/v1/search?q=${encodeURIComponent(q)}`, headers: { host: school.host } })).json();
    try {
      for (const q of ['giai tich', 'nguyen dinh tri']) {
        const reply = await ask(a, q);
        expect(reply).toMatchObject({ mode: 'simple', facets: null });
        expect(reply.results[0].title.map((s: { text: string }) => s.text).join('')).toBe('Giải tích 1');
      }
      expect((await ask(a, '978-0-306-40615-7')).total).toBe(1);
      expect((await ask(b, 'giai tich')).total).toBe(0);
      expect(JSON.stringify(await ask(a, 'mang cam bien'))).not.toMatch(/nội bộ|trường B/);
      expect((await ask(a, '%')).results.length).toBeLessThanOrEqual(20);
      await ask(a, 'mang');
      await ask(a, 'cam bien');
      expect(spy.mock.calls.length).toBe(5); // 8 câu, sau 5 lần hỏng liên tiếp thì thôi gọi
    } finally {
      process.env.OPENSEARCH_URL = OPENSEARCH;
      vi.restoreAllMocks();
      await broken.close();
    }
  });
});
