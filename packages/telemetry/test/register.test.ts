// Chạy bản build trong tiến trình con, đúng như khi vận hành: `node --import @unilib/telemetry/register`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const register = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const received: string[] = [];
const collector = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (request.url === '/v1/traces') received.push(body);
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
});
beforeAll(() => new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve)));
afterAll(() => {
  collector.close();
});

/** Một máy chủ nhỏ tự gọi chính nó một lần, rồi thoát. */
const APP = `
  import http from 'node:http';
  const server = http.createServer((request, response) => response.end(request.headers.traceparent ?? ''));
  server.listen(0, () => {
    http.get({ port: server.address().port, path: '/sach/SV-1?q=bimat' }, (response) => {
      response.resume().on('end', () => server.close());
    });
  });
`;
const run = (env: Record<string, string>) =>
  new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, ['--import', register, '--input-type=module', '-e', APP], {
      env: { PATH: process.env.PATH, ...env }, stdio: 'inherit',
    });
    child.on('close', resolve);
  });

describe('Nạp đo đạc', () => {
  it('không đặt OTEL_EXPORTER_OTLP_ENDPOINT thì không gửi gì', async () => {
    expect(await run({})).toBe(0);
    expect(received).toEqual([]);
  });

  it('đặt thì gửi span đã lọc', async () => {
    const endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
    expect(await run({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint })).toBe(0);
    const all = received.join('');
    expect(all).toContain('http.request.method');
    expect(all).not.toContain('bimat');
    expect(all).not.toContain('SV-1');
  });
});
