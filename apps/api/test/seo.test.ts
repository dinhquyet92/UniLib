import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Seo } from '../src/modules/catalog/public/seo.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

/**
 * API công khai cho sitemap, feed và thẻ Highwire (docs/dac-ta/repo-chuan.md, mục 3.4 và 8), với PostgreSQL thật. Phần dựng
 * XML của web được kiểm ở apps/web/test/seo-xml.test.mjs (XSD sitemap, cấu trúc RSS và Atom).
 */
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const BULK = 10_005;

let admin: pg.Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;

const get = (school: School, path: string, headers: Record<string, string> = {}) => app.inject({ url: path, headers: { host: school.host, ...headers } });
const json = async (school: School, path: string) => {
  const reply = await get(school, path);
  expect(reply.statusCode, `${path}: ${reply.body}`).toBe(200);
  return reply.json();
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'seoa'), await createSchool(admin, 'seob')];
  const run = (text: string, ...values: unknown[]) => admin.query(text, [a.id, ...values]);
  await run(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, `kho.${a.host}`);
  // 10.005 tài liệu công khai, một bản nháp và một bản đã gỡ: tệp 0 đầy 10.000, tệp 1 còn 5 (cộng tài liệu của createSchool).
  await run(`DELETE FROM catalog.item WHERE tenant_id = $1`);
  await run(`DELETE FROM catalog.instance WHERE tenant_id = $1`);
  await run(
    `INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at, updated_at)
     SELECT $1, ('00000000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid, 'book', 'Tài liệu ' || n, 'public',
            timestamptz '2026-01-01' + make_interval(secs => n), timestamptz '2026-02-01' + make_interval(secs => n)
       FROM generate_series(1000, ${999 + BULK}) n`);
  await run(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility) VALUES ($1, $2, 'book', 'Bản nháp', 'staff')`, id(1));
  await run(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'Đã gỡ', 'withdrawn', now())`, id(2));
  // Bộ sưu tập cha và con để thử feed gồm bộ con; tài liệu đầu tiên và cuối cùng vào các bộ.
  await run(`INSERT INTO catalog.collection (tenant_id, id, parent_id, code, name) VALUES ($1, $2, NULL, 'CHA', '{"vi":"Cha & con"}'), ($1, $3, $2, 'CON', '{"vi":"Con"}'), ($1, $4, NULL, 'RONG', '{"vi":"Rỗng"}')`, id(10), id(11), id(12));
  await run(`INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3), ($1, $4, $5)`, id(1000 + BULK - 1), id(10), id(1000), id(11));
  await run(`UPDATE catalog.instance SET abstract = jsonb_build_object('vi', repeat('Chữ dài ', 200)) WHERE tenant_id = $1 AND id = $2`, id(1000 + BULK - 1));
  await run(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, 0, 'Nguyễn Văn A')`, id(1000 + BULK - 1));

  const file = async (instanceId: string, n: number, level: string, embargo: string | null, allowDownload = true, mime = 'application/pdf') => {
    const [object, licence] = [id(100 + n), id(200 + n)];
    await run(`INSERT INTO access.licence (tenant_id, id, name, basis, valid, allow_download) VALUES ($1, $2, 'GP', 'open_licence', daterange('2000-01-01', NULL), $3)`, licence, allowDownload);
    await run(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, object, instanceId);
    await run(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) VALUES ($1, $2, $3, $4, $5)`, object, licence, level, embargo);
    await run(
      `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
       VALUES ($1, $2::uuid, 1, 'reading', $2::text || '/1', $3, 100, sha256('x'), 'clean')`, object, mime);
  };
  await file(id(1000), 1, 'open', null);
  await file(id(1001), 2, 'read_online', '2999-01-01');
  await file(id(1002), 3, 'authenticated', null);
  await file(id(1003), 4, 'closed', null);
  await file(id(1004), 5, 'read_online', null, false); // chỉ đọc trên cổng, cấm tải: không phải "open"
  await file(id(1005), 6, 'open', null, true, 'text/csv'); // mở nhưng không phải PDF

  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4' });
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 120_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('Sitemap', () => {
  it('Tách tệp ở 10.000: chỉ mục báo đủ số tệp', async () => {
    expect(await json(a, '/v1/seo/sitemap')).toMatchObject({ size: 10_000, files: 2 });
    // Trường b chỉ có tài liệu của createSchool: một tệp.
    expect(await json(b, '/v1/seo/sitemap')).toMatchObject({ files: 1 });
  });

  it('Mỗi tệp đúng số dòng, xếp theo id, không trùng giữa các tệp, chỉ tài liệu công khai', async () => {
    const [first, second] = [await json(a, '/v1/seo/sitemap/0'), await json(a, '/v1/seo/sitemap/1')];
    expect(first.items).toHaveLength(10_000);
    expect(second.items).toHaveLength(BULK - 10_000);
    const ids: string[] = [...first.items, ...second.items].map((item: { id: string }) => item.id);
    expect(new Set(ids).size).toBe(BULK);
    expect([...ids].sort()).toEqual(ids);
    expect(ids).not.toContain(id(1)); // bản nháp
    expect(ids).not.toContain(id(2)); // đã gỡ
    expect(first.items[0]).toMatchObject({ id: id(1000), title: 'Tài liệu 1000' });
    expect(first.items[0].updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  it('Tệp không có thì 404', async () => {
    expect((await get(a, '/v1/seo/sitemap/2')).statusCode).toBe(404);
    expect((await get(a, '/v1/seo/sitemap/abc')).statusCode).toBe(400);
    expect((await get(a, '/v1/seo/sitemap/-1')).statusCode).toBe(404);
  });

  it('Tài liệu gỡ khỏi kho biến mất khỏi sitemap (đọc thẳng Seo, bỏ qua bộ nhớ đệm 60 giây của API)', async () => {
    const sitemap = (n: number) => app.get(TenantContext).run(a, () => app.get(Seo, { strict: false }).sitemap(n));
    expect((await sitemap(0)).map((item) => item.id)).toContain(id(1100));
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE tenant_id = $1 AND id = $2`, [a.id, id(1100)]);
    const [first, second] = [await sitemap(0), await sitemap(1)];
    expect([...first, ...second].map((item) => item.id)).not.toContain(id(1100));
    expect(first).toHaveLength(10_000);
    expect(second).toHaveLength(BULK - 10_000 - 1);
    await admin.query(`UPDATE catalog.instance SET visibility = 'public' WHERE tenant_id = $1 AND id = $2`, [a.id, id(1100)]);
  });

  it('Không lẫn dữ liệu giữa hai trường', async () => {
    const items: { id: string }[] = (await json(b, '/v1/seo/sitemap/0')).items;
    expect(items.map((item) => item.id)).toEqual([b.instanceId]);
  });

  it('ETag: gửi lại If-None-Match thì 304; Cache-Control công khai', async () => {
    const first = await get(a, '/v1/seo/sitemap');
    expect(first.headers['cache-control']).toBe('public, max-age=60');
    const again = await get(a, '/v1/seo/sitemap', { 'if-none-match': first.headers.etag as string });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
  });
});

describe('Feed', () => {
  it('Mới công bố nhất trước, tối đa 50 mục, không có tài liệu nháp hay đã gỡ', async () => {
    const feed = await json(a, '/v1/seo/feed');
    expect(feed.collection).toBeNull();
    expect(feed.items).toHaveLength(50);
    expect(feed.items[0].id).toBe(id(1000 + BULK - 1));
    expect(feed.items[1].id).toBe(id(1000 + BULK - 2));
    const dates: string[] = feed.items.map((item: { publishedAt: string }) => item.publishedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(feed.items.map((item: { id: string }) => item.id)).not.toContain(id(1));
  });

  it('Tóm tắt không quá 500 ký tự, tác giả có mặt, không có địa chỉ tệp', async () => {
    const [top] = (await json(a, '/v1/seo/feed')).items;
    expect([...top.summary].length).toBeLessThanOrEqual(500);
    expect(top.summary.endsWith('…')).toBe(true);
    expect(top.authors).toEqual(['Nguyễn Văn A']);
    expect(JSON.stringify(top)).not.toMatch(/bitstream|storage|seaweed/i);
  });

  it('Feed của bộ sưu tập gồm cả bộ con; bộ sưu tập rỗng cho danh sách rỗng; mã lạ 404', async () => {
    const parent = await json(a, `/v1/seo/feed?collection=${id(10)}`);
    expect(parent.collection).toEqual({ id: id(10), name: 'Cha & con' });
    expect(parent.items.map((item: { id: string }) => item.id)).toEqual([id(1000 + BULK - 1), id(1000)]);
    const child = await json(a, `/v1/seo/feed?collection=${id(11)}`);
    expect(child.items.map((item: { id: string }) => item.id)).toEqual([id(1000)]);
    expect((await json(a, `/v1/seo/feed?collection=${id(12)}`)).items).toEqual([]);
    expect((await get(a, `/v1/seo/feed?collection=${id(99)}`)).statusCode).toBe(404);
    expect((await get(a, '/v1/seo/feed?collection=khong-phai-uuid')).statusCode).toBe(400);
    // Bộ sưu tập của trường khác không thấy được.
    expect((await get(b, `/v1/seo/feed?collection=${id(10)}`)).statusCode).toBe(404);
  });
});

describe('citation_pdf_url', () => {
  const pdf = async (n: number) => (await json(a, `/v1/seo/instances/${id(n)}`)).pdfUrl;

  it('Chỉ khi PDF mở cho mọi người, theo địa chỉ bitstream ở tên miền kho', async () => {
    expect(await pdf(1000)).toBe(`http://kho.${a.host}/server/api/core/bitstreams/${id(101)}/content`);
  });

  it('Embargo, hạn chế, đóng, chỉ đọc trên cổng, không phải PDF, chỉ bản in: không có', async () => {
    for (const n of [1001, 1002, 1003, 1004, 1005, 1006]) expect(await pdf(n), String(n)).toBeNull();
  });

  it('Tài liệu nháp, đã gỡ hoặc của trường khác: 404', async () => {
    for (const n of [1, 2]) expect((await get(a, `/v1/seo/instances/${id(n)}`)).statusCode).toBe(404);
    expect((await get(b, `/v1/seo/instances/${id(1000)}`)).statusCode).toBe(404);
  });
});
