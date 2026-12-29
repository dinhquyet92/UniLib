import { Controller, Get, type ExecutionContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Reflector } from '@nestjs/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import { Access } from '../src/auth/public.js';
import { buildSpec, checkDeprecation } from '../src/modules/openapi/builder.js';
import { Deprecated, PublicApi } from '../src/modules/openapi/decorators.js';
import { DeprecationHeaders } from '../src/modules/openapi/openapi.module.js';
import { createSchool, type School } from './schools.js';

const COMMITTED = new URL('../../../packages/sdk/openapi.json', import.meta.url);

let admin: Pool;
let app: NestFastifyApplication;
let a: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'oa');
  process.env.DATABASE_URL = inject('appUrl');
  app = await createApp(AppModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { host: a.host, ...headers } });

describe('/v1/openapi.json', () => {
  it('công khai, cache 300 giây, mở CORS, không lộ tên trường hay tên miền', async () => {
    const reply = await get('/v1/openapi.json');
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['cache-control']).toBe('public, max-age=300');
    expect(reply.headers['access-control-allow-origin']).toBe('*');
    expect(reply.body).not.toContain(a.host);
    expect(reply.body).not.toContain(a.slug);
    const spec = reply.json();
    expect(spec.openapi).toBe('3.1.1');
    expect(spec.servers).toEqual([{ url: '/' }]);
  });

  it('chỉ chứa đúng các tuyến đã gắn @PublicApi; không tuyến nội bộ nào lọt vào', async () => {
    const spec = (await get('/v1/openapi.json')).json();
    const routes = Object.entries<Record<string, unknown>>(spec.paths).flatMap(([path, verbs]) => Object.keys(verbs).map((verb) => `${verb.toUpperCase()} ${path}`));
    expect(routes.sort()).toEqual([
      'DELETE /v1/holds/{id}', 'GET /.well-known/unilib', 'GET /v1/bookings', 'GET /v1/instances', 'GET /v1/instances/changes', 'GET /v1/instances/{id}',
      'GET /v1/instances/{id}/cite', 'GET /v1/patrons/{code}/holds', 'GET /v1/patrons/{code}/loans', 'GET /v1/reading-lists', 'GET /v1/reading-lists/{id}',
      'GET /v1/search', 'GET /v1/search/suggest', 'POST /v1/patrons/{code}/holds',
    ]);
    for (const path of Object.keys(spec.paths)) expect(path).not.toMatch(/cataloging|circulation|settings|admin|machine/);
  });

  it('khớp bản đã commit ở packages/sdk/openapi.json (UPDATE_SPEC=1 để ghi lại)', async () => {
    const live = `${JSON.stringify((await get('/v1/openapi.json')).json(), null, 2)}\n`;
    if (process.env.UPDATE_SPEC === '1') writeFileSync(COMMITTED, live);
    expect(live, 'spec đã đổi: chạy lại với UPDATE_SPEC=1, đổi bỏ hoặc đổi nghĩa thì phải ra /v2').toBe(readFileSync(COMMITTED, 'utf8'));
  });

  it('trang /v1/docs là HTML tĩnh, không script, không tải gì ngoài', async () => {
    const reply = await get('/v1/docs');
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['content-type']).toContain('text/html');
    expect(reply.body).not.toMatch(/<script|https?:\/\/(?!localhost)/i);
    expect(reply.body).toContain('/v1/search');
  });
});

describe('well-known', () => {
  it('thêm openapi, webhook, release; version và tên giữ nguyên làm hợp đồng', async () => {
    const body = (await get('/.well-known/unilib')).json();
    expect(body.name).toBe('UniLib');
    expect(body.version).toBe('1.0');
    expect(body.release).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.interfaces.openapi).toEqual({ path: '/v1/openapi.json' });
    expect(body.interfaces.webhook).toEqual({ path: '/v1/webhooks' });
    expect(body.interfaces.api).toEqual({ version: 'v1', path: '/v1' });
    expect((await get(body.interfaces.openapi.path)).statusCode).toBe(200);
  });
});

describe('@Deprecated', () => {
  const ok = { since: '2027-01-01', sunset: '2028-01-01', link: 'https://example.test/doi' };
  it('hạn ngừng phải cách ngày lỗi thời ít nhất 12 tháng, ngày phải đúng dạng', () => {
    expect(() => checkDeprecation('x', ok)).not.toThrow();
    expect(() => checkDeprecation('x', { ...ok, sunset: '2027-12-31' })).toThrow(/12 tháng/);
    expect(() => checkDeprecation('x', { ...ok, sunset: 'mai' })).toThrow(/YYYY-MM-DD/);
    expect(() => checkDeprecation('x', { ...ok, link: 'doi' })).toThrow(/link/);
  });

  @Controller('v1/thu')
  class Old {
    @Get(':id') @Access('public') @PublicApi({ summary: 's', tag: 't', params: { id: {} } }) @Deprecated(ok) cu() { return {}; }
    @Get('sai') @Access('public') @PublicApi({ summary: 's', tag: 't', params: { khong: {} } }) sai() { return {}; }
  }

  it('spec đánh dấu deprecated; khai tham số không có trên đường dẫn thì từ chối', () => {
    expect(() => buildSpec({ classes: [Old], webhookEvents: [] }, '1.0.0')).toThrow(/khong/);
    class Good { @Get(':id') @Access('public') @PublicApi({ summary: 's', tag: 't' }) @Deprecated(ok) cu() { return {}; } }
    Reflect.defineMetadata('path', 'v1/thu', Good);
    const spec = buildSpec({ classes: [Good], webhookEvents: [] }, '1.0.0') as { paths: Record<string, Record<string, { deprecated?: boolean; parameters: unknown[] }>> };
    expect(spec.paths['/v1/thu/{id}']?.get?.deprecated).toBe(true);
    expect(spec.paths['/v1/thu/{id}']?.get?.parameters).toHaveLength(1);
  });

  it('đặt đủ ba header Deprecation, Sunset, Link', () => {
    const headers: Record<string, string> = {};
    const context = { getHandler: () => Old.prototype.cu, switchToHttp: () => ({ getResponse: () => ({ header: (k: string, v: string) => (headers[k] = v) }) }) } as unknown as ExecutionContext;
    new DeprecationHeaders(new Reflector()).intercept(context, { handle: () => 'next' as never });
    expect(headers).toEqual({
      deprecation: `@${Date.parse('2027-01-01T00:00:00Z') / 1000}`,
      sunset: 'Sat, 01 Jan 2028 00:00:00 GMT',
      link: '<https://example.test/doi>; rel="deprecation"',
    });
  });
});

describe('SDK gọi API thật', () => {
  it('đọc tài liệu, tìm kiếm; lỗi thành ApiProblem có traceId', async () => {
    const { createClient, ApiProblem } = await import('@unilib/sdk');
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as { port: number };
    // API suy ra trường từ header Host, mà fetch của Node không cho đặt, nên dựng fetch trên http.
    const withHost: typeof fetch = (input) =>
      new Promise((resolve, reject) => {
        const request = httpRequest(String(input), { headers: { host: a.host, accept: 'application/json' } }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => resolve(new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), { status: response.statusCode ?? 0, headers: response.headers as Record<string, string> })));
        });
        request.on('error', reject).end();
      });
    const client = createClient({ baseUrl: `http://127.0.0.1:${port}`, fetch: withHost });
    const search = await client.get('/v1/search', { query: { q: 'abc' } });
    expect(search).toMatchObject({ page: 1 });
    expect(Array.isArray(await client.get('/v1/instances'))).toBe(true);
    const missing = await client.get('/v1/instances/{id}', { path: { id: '00000000-0000-4000-8000-000000000000' } }).catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(ApiProblem);
    expect((missing as InstanceType<typeof ApiProblem>).status).toBe(404);
    expect((missing as InstanceType<typeof ApiProblem>).traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
