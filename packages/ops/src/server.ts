import { createServer, type Server } from 'node:http';
import type { Check } from './checks.js';
import type { Registry } from './metrics.js';

export interface Heartbeat { readonly lastOk: number | null; readonly startedAt: number; readonly everyMs: number }

export interface OpsState {
  readonly service: string;
  readonly registry: Registry;
  readonly checks: readonly Check[];
  /** Việc nền (chỉ worker): quá 3 chu kỳ chưa thành công thì worker chưa sẵn sàng. */
  readonly jobs: Map<string, Heartbeat>;
  readonly now?: () => number;
}

const CACHE_MS = 5_000;

export async function readiness(state: OpsState, cache = { at: 0, body: null as null | { status: number; json: unknown } }) {
  const now = (state.now ?? Date.now)();
  if (cache.body && now - cache.at < CACHE_MS) return cache.body;
  const components: Record<string, string> = {};
  let ready = true;
  await Promise.all(state.checks.map(async (check) => {
    try {
      await check.run();
      components[check.name] = 'ok';
      state.registry.set('unilib_dependency_up', 1, { dep: check.name });
    } catch (error) {
      // Không đưa chuỗi kết nối hay thông điệp thô ra ngoài: chỉ loại lỗi.
      components[check.name] = check.soft ? 'cảnh báo' : 'lỗi';
      state.registry.set('unilib_dependency_up', 0, { dep: check.name });
      console.error(`readyz: ${check.name}: ${(error as Error).name}${check.soft ? ' (chỉ cảnh báo)' : ''}`);
      if (!check.soft) ready = false;
    }
  }));
  for (const [name, job] of state.jobs) {
    const late = now - (job.lastOk ?? job.startedAt) > 3 * job.everyMs;
    components[`viec:${name}`] = late ? 'quá hạn' : 'ok';
    if (late) ready = false;
  }
  cache.at = now;
  cache.body = { status: ready ? 200 : 503, json: { status: ready ? 'ok' : 'chưa sẵn sàng', service: state.service, components } };
  return cache.body;
}

/** Cổng ops: chỉ nghe mạng nội bộ, KHÔNG xác thực, không publish ra ngoài. */
export function startOpsServer(state: OpsState, port: number): Server {
  const cache = { at: 0, body: null as null | { status: number; json: unknown } };
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0];
    if (path === '/healthz') return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    if (path === '/metrics') return void response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(state.registry.render());
    if (path === '/readyz') {
      return void readiness(state, cache).then(({ status, json }) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json)));
    }
    response.writeHead(404).end();
  });
  // Cổng bận (Next.js tách tiến trình con thừa kế NODE_OPTIONS): tiến trình đầu giữ cổng, các tiến trình sau im lặng bỏ qua.
  server.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EADDRINUSE') console.error('ops:', error.message); });
  server.listen(port, process.env.OPS_BIND || '0.0.0.0'); // OPS_BIND=127.0.0.1 khi worker chạy thẳng trên máy ảo, ngoài container
  server.unref();
  return server;
}
