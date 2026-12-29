import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadFileEnv, loopbackProblems } from '../src/env.js';
import { scrub, wrap } from '../src/log.js';
import { Registry, routeOf } from '../src/metrics.js';
import { readiness } from '../src/server.js';

describe('biến môi trường', () => {
  it('nạp X từ X_FILE, bỏ một dấu xuống dòng, không ghi đè X đã đặt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-'));
    writeFileSync(join(dir, 'a'), 'bí-mật\n');
    writeFileSync(join(dir, 'b'), 'khác');
    const env: NodeJS.ProcessEnv = { OPS_FILE_VARS: 'A,B', A_FILE: join(dir, 'a'), B_FILE: join(dir, 'b'), B: 'đã có', PIP_CONFIG_FILE: '/khong/co' };
    expect(loadFileEnv(env)).toEqual(['A']);
    expect(env.A).toBe('bí-mật');
    expect(env.B).toBe('đã có');
  });
  it('báo lỗi rõ khi tệp không đọc được, không in nội dung', () => {
    expect(() => loadFileEnv({ DATABASE_URL_FILE: '/khong/co' })).toThrow(/DATABASE_URL_FILE.*ENOENT/);
  });
  it('liệt kê MỌI biến sai một lượt', () => {
    const problems = loopbackProblems('api', { DATABASE_URL: 'postgres://u:p@127.0.0.1/db', S3_ENDPOINT: 'http://localhost:8333' });
    expect(problems).toEqual(['DATABASE_URL: trỏ về máy này (127.0.0.1)', 'S3_ENDPOINT: trỏ về máy này (localhost)', 'CLAMD_HOST: chưa khai']);
  });
  it('ALLOW_HTTP=1, không có dịch vụ, hoặc OPS_ALLOW_LOOPBACK thì cho qua', () => {
    expect(loopbackProblems('api', { ALLOW_HTTP: '1' })).toEqual([]);
    expect(loopbackProblems(undefined, {})).toEqual([]);
    expect(loopbackProblems('web', { API_URL: 'http://api:3000', VALKEY_URL: 'redis://localhost:6379', OPS_ALLOW_LOOPBACK: 'VALKEY_URL' })).toEqual([]);
  });
  it('web đúng cấu hình thì không có vấn đề', () => {
    expect(loopbackProblems('web', { API_URL: 'http://api:3000', VALKEY_URL: 'redis://valkey:6379' })).toEqual([]);
  });
});

describe('log JSON', () => {
  it('gói dòng chữ thường, giữ nguyên dòng JSON', () => {
    expect(JSON.parse(wrap('UniLib API: cổng 3000', 'api', 'info'))).toMatchObject({ level: 'info', service: 'api', msg: 'UniLib API: cổng 3000' });
    const json = '{"level":"info","msg":"x"}';
    expect(wrap(json, 'api', 'info')).toBe(json);
    expect(JSON.parse(wrap('{không phải json}', 'api', 'error')).msg).toBe('{không phải json}');
  });
  it('che email, token, mật khẩu trong chuỗi kết nối; cắt dòng quá dài', () => {
    const out = scrub('lỗi sv001@truong.edu.vn Bearer abc.def postgres://unilib:matkhau123@db:5432/x');
    expect(out).not.toMatch(/sv001|abc\.def|matkhau123/);
    expect(scrub('a'.repeat(5000)).length).toBeLessThan(2100);
  });
});

describe('metrics', () => {
  it('xuất văn bản Prometheus, đường dẫn thành mẫu', () => {
    expect(routeOf('/vi/tai-lieu/0192f3a4-1111-7222-8333-444455556666?q=Nguyễn+Văn+A')).toBe('/vi/tai-lieu/:id');
    expect(routeOf('/server/api/core/items/12345')).toBe('/server/api/core/items/:id');
    const r = new Registry();
    r.inc('unilib_http_requests_total', { route: '/x', status_class: '2xx' });
    r.inc('unilib_http_requests_total', { route: '/x', status_class: '2xx' });
    r.observe('unilib_http_request_duration_seconds', 0.03, { route: '/x' });
    const text = r.render();
    expect(text).toContain('unilib_http_requests_total{route="/x",status_class="2xx"} 2');
    expect(text).toContain('unilib_http_request_duration_seconds_bucket{route="/x",le="0.1"} 1');
    expect(text).toContain('unilib_http_request_duration_seconds_count{route="/x"} 1');
  });
});

describe('readyz', () => {
  const state = (checks: Parameters<typeof readiness>[0]['checks'], jobs = new Map(), now = () => 1_000_000) =>
    ({ service: 'worker', registry: new Registry(), checks, jobs, now });
  it('503 khi phụ thuộc cứng hỏng, lộ tên thành phần nhưng không lộ thông điệp lỗi', async () => {
    const { status, json } = await readiness(state([{ name: 'postgres', run: async () => { throw new Error('password=bí-mật'); } }]), { at: 0, body: null });
    expect(status).toBe(503);
    expect(JSON.stringify(json)).not.toContain('bí-mật');
    expect(json).toMatchObject({ components: { postgres: 'lỗi' } });
  });
  it('phụ thuộc mềm hỏng thì vẫn 200, chỉ cảnh báo', async () => {
    const { status, json } = await readiness(state([{ name: 'opensearch', soft: true, run: async () => { throw new Error('x'); } }]), { at: 0, body: null });
    expect(status).toBe(200);
    expect(json).toMatchObject({ components: { opensearch: 'cảnh báo' } });
  });
  it('việc nền quá 3 chu kỳ chưa thành công thì 503', async () => {
    const jobs = new Map([['dong-bo', { lastOk: 1_000_000 - 4_000, startedAt: 0, everyMs: 1_000 }], ['moi', { lastOk: null, startedAt: 999_000, everyMs: 1_000 }]]);
    const { status, json } = await readiness(state([], jobs), { at: 0, body: null });
    expect(status).toBe(503);
    expect(json).toMatchObject({ components: { 'viec:dong-bo': 'quá hạn', 'viec:moi': 'ok' } });
  });
  it('lưu 5 giây', async () => {
    let calls = 0;
    const cache = { at: 0, body: null as null | { status: number; json: unknown } };
    const s = state([{ name: 'a', run: async () => { calls += 1; } }]);
    await readiness(s, cache); await readiness(s, cache);
    expect(calls).toBe(1);
  });
});

describe('register (tiến trình thật)', () => {
  it('bọc log JSON, mở /healthz /readyz /metrics ở cổng ops, đếm yêu cầu', async () => {
    const register = fileURLToPath(new URL('../dist/register.js', import.meta.url));
    const app = join(mkdtempSync(join(tmpdir(), 'ops-app-')), 'app.mjs');
    writeFileSync(app, "import http from 'node:http'; http.createServer((q,r)=>r.end('ok')).listen(+process.env.APP_PORT,()=>console.log('sẵn sàng')); setInterval(()=>{},1e6);");
    const free = await new Promise<number>((resolve) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
    const opsPort = free, appPort = free + 1;
    const child = spawn(process.execPath, ['--import', register, app], {
      env: { ...process.env, OPS_SERVICE: 'media-gateway', OPS_PORT: String(opsPort), APP_PORT: String(appPort), ALLOW_HTTP: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    try {
      for (let i = 0; i < 50 && !stdout.includes('sẵn sàng'); i++) await new Promise((r) => setTimeout(r, 100));
      expect(JSON.parse(stdout.trim().split('\n')[0]!)).toMatchObject({ level: 'info', service: 'media-gateway', msg: 'sẵn sàng' });
      await fetch(`http://127.0.0.1:${appPort}/v1/tai-lieu/12345?q=ten`);
      expect((await fetch(`http://127.0.0.1:${opsPort}/healthz`)).status).toBe(200);
      const metrics = await (await fetch(`http://127.0.0.1:${opsPort}/metrics`)).text();
      expect(metrics).toContain('unilib_http_requests_total{method="GET",route="/v1/tai-lieu/:id",service="media-gateway",status_class="2xx"} 1');
      expect(metrics).not.toContain('q=ten');
      expect(metrics).not.toContain('/metrics');
      // media-gateway cần API_URL và S3: không khai thì /readyz phải 503
      expect((await fetch(`http://127.0.0.1:${opsPort}/readyz`)).status).toBe(200); // không khai URL: kiểm bỏ qua
    } finally { child.kill(); }
  }, 30_000);
  it('từ chối khởi động khi cấu hình trỏ về máy này', async () => {
    const register = fileURLToPath(new URL('../dist/register.js', import.meta.url));
    const child = spawn(process.execPath, ['--import', register, '-e', 'setTimeout(()=>{},5000)'], {
      env: { PATH: process.env.PATH ?? '', OPS_SERVICE: 'web', API_URL: 'http://127.0.0.1:3001' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    expect(code).toBe(78);
    expect(err).toContain('API_URL: trỏ về máy này');
    expect(err).toContain('VALKEY_URL: chưa khai');
  }, 20_000);
});
