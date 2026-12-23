import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

let admin: Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  [a, b] = [await createSchool(admin, 'aa'), await createSchool(admin, 'bb')];
  process.env.DATABASE_URL = inject('appUrl');
  app = await createApp(AppModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

const get = (host: string, url: string) => app.inject({ method: 'GET', url, headers: { host } });

describe('/.well-known/unilib', () => {
  it('công khai, mỗi trường thấy đúng trường của mình', async () => {
    const ra = await get(a.host, '/.well-known/unilib');
    const rb = await get(b.host, '/.well-known/unilib');
    expect(ra.statusCode).toBe(200);
    expect(ra.json().tenant).toBe(a.slug);
    expect(rb.json().tenant).toBe(b.slug);
    expect(ra.headers['cache-control']).toBe('public, max-age=300');
  });
  it('chỉ liệt kê giao diện có thật và dùng đường dẫn tương đối', async () => {
    const body = (await get(a.host, '/.well-known/unilib')).json();
    expect(body.name).toBe('UniLib');
    for (const i of Object.values(body.interfaces) as { path: string }[]) expect(i.path.startsWith('/')).toBe(true);
    const probe = await get(a.host, body.interfaces.search.path);
    expect(probe.statusCode).toBe(200); // địa chỉ khai báo gọi được thật
  });
  it('tên miền lạ không nhận được gì', async () => {
    expect((await get('khong-co.example', '/.well-known/unilib')).statusCode).toBeGreaterThanOrEqual(400);
  });
});

describe('loại tài liệu cho liên thông', () => {
  const insert = (kind: string) =>
    admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title) VALUES ($1, $2, 'x')`, [a.id, kind]);
  it('nhận learning_object và learning_resource, vẫn từ chối loại lạ', async () => {
    await expect(insert('learning_object')).resolves.toBeDefined();
    await expect(insert('learning_resource')).resolves.toBeDefined();
    await expect(insert('khong-co')).rejects.toThrow(/check/i);
  });
});
