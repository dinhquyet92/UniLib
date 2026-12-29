import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

// GET /server/api/core/collections tối thiểu (docs/dac-ta/repo-chuan.md, mục 3.8), với PostgreSQL thật.
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
let admin: pg.Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;
let closed: School; // chưa khai tên miền kho

const kho = (school: School) => `kho.${school.host}`;
const get = (school: School, path: string, host = kho(school)) => app.inject({ url: `/server/api${path}`, headers: { host } });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b, closed] = [await createSchool(admin, 'dca'), await createSchool(admin, 'dcb'), await createSchool(admin, 'dcc')];
  for (const school of [a, b]) await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, [school.id, kho(school)]);
  const run = (text: string, ...values: unknown[]) => admin.query(text, [a.id, ...values]);
  await run(`INSERT INTO catalog.collection (tenant_id, id, parent_id, code, name) VALUES ($1, $2, NULL, 'LV', '{"vi":"Luận văn"}'), ($1, $3, $2, 'LV-CNTT', '{"vi":"Công nghệ thông tin"}'), ($1, $4, NULL, 'SACH', '{"vi":"Sách","en":"Books"}')`, id(1), id(2), id(3));
  await run(`INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3)`, a.instanceId, id(2));
  await run(`INSERT INTO catalog.collection (tenant_id, id, parent_id, code, name) VALUES ($1, $2, NULL, 'KHAC', '{"vi":"Chỉ trường A"}')`, id(9));
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4' });
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('core/collections', () => {
  it('Danh sách phẳng, xếp theo tên; mỗi bộ sưu tập là một Collection kèm số tài liệu nằm thẳng trong nó', async () => {
    const reply = await get(a, '/core/collections');
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['cache-control']).toBe('public, max-age=60');
    const body = reply.json();
    expect(body.page).toEqual({ number: 0, size: 20, totalPages: 1, totalElements: 4 });
    expect(body._embedded.collections.map((c: { name: string }) => c.name)).toEqual(['Chỉ trường A', 'Công nghệ thông tin', 'Luận văn', 'Sách']);
    expect(body._embedded.collections.find((c: { uuid: string }) => c.uuid === id(2))).toMatchObject({
      id: id(2), uuid: id(2), name: 'Công nghệ thông tin', handle: null, archivedItemsCount: 1, type: 'collection',
      _links: { self: { href: `http://${kho(a)}/server/api/core/collections/${id(2)}` } },
    });
    // Bộ sưu tập cha không gồm tài liệu của bộ con: giống scope của REST DSpace.
    expect(body._embedded.collections.find((c: { uuid: string }) => c.uuid === id(1)).archivedItemsCount).toBe(0);
  });

  it('Phân trang bằng page và size', async () => {
    const body = (await get(a, '/core/collections?size=3&page=1')).json();
    expect(body.page).toEqual({ number: 1, size: 3, totalPages: 2, totalElements: 4 });
    expect(body._embedded.collections.map((c: { name: string }) => c.name)).toEqual(['Sách']);
    expect((await get(a, '/core/collections?size=abc')).statusCode).toBe(400);
  });

  it('Một Collection theo mã; mã lạ, sai dạng hoặc của trường khác là 404', async () => {
    expect((await get(a, `/core/collections/${id(3)}`)).json()).toMatchObject({ uuid: id(3), name: 'Sách' });
    for (const bad of [id(99), 'khong-phai-uuid']) expect((await get(a, `/core/collections/${bad}`)).statusCode, bad).toBe(404);
    expect((await get(b, `/core/collections/${id(9)}`)).statusCode).toBe(404);
    expect((await get(b, '/core/collections')).json().page.totalElements).toBe(0);
  });

  it('Trường chưa mở kho: 404. Không có Community', async () => {
    expect((await get(closed, '/core/collections', closed.host)).statusCode).toBe(404);
    expect((await get(a, '/core/communities')).statusCode).toBe(404);
  });
});
