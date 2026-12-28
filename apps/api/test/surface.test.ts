import { BadRequestException, ConflictException, type ArgumentsHost } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { connectionSettings } from '../src/database/pool.js';
import { collisions, ProblemFilter, problemBody } from '../src/http/problem.js';
import { traceIdFrom } from '../src/http/trace.js';
import { createSchool, type School } from './schools.js';

let admin: Pool;
let app: NestFastifyApplication;
let a: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'su');
  process.env.DATABASE_URL = inject('appUrl');
  app = await createApp(AppModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

const get = (host: string, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { host, ...headers } });

describe('lỗi theo RFC 9457', () => {
  it('tên miền lạ: problem+json, giữ khoá cũ, có traceId', async () => {
    const reply = await get('khong-co.example', '/v1/me');
    expect(reply.statusCode).toBe(404);
    expect(reply.headers['content-type']).toContain('application/problem+json');
    const body = reply.json();
    expect(body).toMatchObject({ type: 'about:blank', title: 'Not Found', status: 404, statusCode: 404, message: 'Not Found', detail: 'Not Found' });
    expect(body.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(reply.headers['x-trace-id']).toBe(body.traceId);
  });

  it('401 và 404 của tuyến vẫn mang statusCode, message, error như Nest', async () => {
    const noToken = await get(a.host, '/v1/me');
    expect(noToken.statusCode).toBe(401);
    expect(noToken.json()).toMatchObject({ status: 401, statusCode: 401, message: 'Unauthorized' });
    const missing = await get(a.host, '/v1/khong-co-tuyen-nay');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ status: 404, statusCode: 404, error: 'Not Found' });
    expect(missing.headers['content-type']).toContain('application/problem+json');
  });

  it('thân JSON hỏng: lỗi của Fastify cũng thành problem+json', async () => {
    const reply = await app.inject({ method: 'POST', url: '/v1/auth/link', headers: { host: a.host, 'content-type': 'application/json' }, payload: '{hỏng' });
    expect(reply.statusCode).toBe(400);
    expect(reply.headers['content-type']).toContain('application/problem+json');
    expect(reply.json()).toMatchObject({ status: 400, statusCode: 400 });
  });

  it('traceparent hợp lệ được dùng, giá trị lạ bị bỏ', async () => {
    const id = '4bf92f3577b34da6a3ce929d0e0e4736';
    const ok = await get(a.host, '/v1/khong-co', { traceparent: `00-${id}-00f067aa0ba902b7-01` });
    expect(ok.json().traceId).toBe(id);
    const bad = await get(a.host, '/v1/khong-co', { traceparent: '<script>' });
    expect(bad.json().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(bad.json())).not.toContain('script');
    expect(traceIdFrom(`00-${'0'.repeat(32)}-00f067aa0ba902b7-01`)).not.toBe('0'.repeat(32));
  });
});

describe('problemBody và bộ lọc', () => {
  it('khoá cũ thắng khoá chuẩn khi trùng, code thành type', () => {
    const body = problemBody(409, { code: 'over_balance', message: 'quá', fields: { a: 1 }, title: 'cũ' }, 't'.repeat(32));
    expect(body).toMatchObject({ type: 'urn:unilib:error:over_balance', status: 409, detail: 'quá', code: 'over_balance', fields: { a: 1 }, title: 'cũ' });
    expect(collisions({ title: 'x', code: 'y' })).toEqual(['title']);
  });
  it('mảng message (kiểm tra thân) gộp thành detail, vẫn giữ mảng', () => {
    const body = problemBody(400, { message: ['a', 'b'] }, '');
    expect(body.detail).toBe('a; b');
    expect(body.message).toEqual(['a', 'b']);
    expect('traceId' in body).toBe(false);
  });
  it('lỗi bất ngờ: 500 câu chung, không lộ chi tiết; HttpException giữ nguyên thân', () => {
    const sent: unknown[] = [];
    const reply = { status: () => reply, type: () => reply, header: () => reply, send: (body: unknown) => sent.push(body) };
    const host = { switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: '/x?q=1' }), getResponse: () => reply }) } as unknown as ArgumentsHost;
    const filter = new ProblemFilter();
    filter.catch(new Error('mật khẩu CSDL là abc'), host);
    expect(JSON.stringify(sent[0])).not.toContain('abc');
    expect(sent[0]).toMatchObject({ status: 500, detail: 'Internal Server Error' });
    filter.catch(new ConflictException({ code: 'x_y', message: 'm' }), host);
    expect(sent[1]).toMatchObject({ status: 409, code: 'x_y', type: 'urn:unilib:error:x_y' });
    filter.catch(new BadRequestException('sai'), host);
    expect(sent[2]).toMatchObject({ statusCode: 400, message: 'sai', error: 'Bad Request' });
  });
});

describe('header bảo mật và CORS', () => {
  it('mọi phản hồi có nosniff, no-referrer, frame-ancestors', async () => {
    for (const url of ['/healthz', '/v1/me', '/.well-known/unilib']) {
      const { headers } = await get(a.host, url);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      expect(headers['content-security-policy']).toBe("frame-ancestors 'none'");
      expect(headers['strict-transport-security']).toBeUndefined();
    }
  });
  it('chỉ well-known được CORS mở, không kèm credentials', async () => {
    const open = await get(a.host, '/.well-known/unilib');
    expect(open.headers['access-control-allow-origin']).toBe('*');
    expect(open.headers['access-control-allow-credentials']).toBeUndefined();
    expect((await get(a.host, '/v1/search?q=a')).headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('cấu hình CSDL và HSTS', () => {
  const url = 'postgres://u:p@db.example:5432/unilib?sslmode=disable&application_name=x';
  it('off: không đặt ssl', () => {
    expect(connectionSettings({ url, max: 1 })).toEqual({ connectionString: url });
  });
  it('verify: luôn kiểm chứng chỉ, bỏ sslmode trong địa chỉ', () => {
    const settings = connectionSettings({ url, max: 1, tls: 'verify' });
    expect(settings.ssl).toEqual({ rejectUnauthorized: true });
    expect(settings.connectionString).not.toContain('sslmode');
    expect(settings.connectionString).toContain('application_name=x');
  });
  it('giá trị lạ bị từ chối; HSTS mặc định tắt', () => {
    const env = { DATABASE_URL: 'postgres://x' };
    expect(() => loadConfig({ ...env, DATABASE_TLS: 'require' })).toThrow(/DATABASE_TLS/);
    expect(loadConfig(env).hsts).toBe(false);
    expect(loadConfig({ ...env, HSTS: 'on' }).hsts).toBe(true);
    expect(loadConfig({ ...env, DATABASE_TLS: 'verify' }).database.tls).toBe('verify');
  });
});
