// Nạp trước mã ứng dụng: `node --import @unilib/ops/register dist/main.js` (API, worker, media-gateway, Next.js).
// Chỉ bật khi đặt OPS_SERVICE (ảnh Docker đặt sẵn); không đặt thì không làm gì, máy phát triển và bài thử như cũ.
import { checksFor } from './checks.js';
import { loadFileEnv, loopbackProblems } from './env.js';
import { installJsonLogs } from './log.js';
import { Registry, routeOf } from './metrics.js';
import { type Heartbeat, startOpsServer } from './server.js';
import http from 'node:http';

const service = process.env.OPS_SERVICE;

if (service) {
  loadFileEnv();
  installJsonLogs(service);
  const problems = loopbackProblems(service);
  if (problems.length) {
    console.error(`Từ chối khởi động ${service}: cấu hình trỏ về máy này hoặc thiếu. Đặt ALLOW_HTTP=1 (chỉ máy phát triển) hoặc OPS_ALLOW_LOOPBACK=<tên biến,...>:\n  ${problems.join('\n  ')}`);
    process.exit(78);
  }

  const registry = new Registry();
  const jobs = new Map<string, Heartbeat>();
  const opsPort = Number(process.env.OPS_PORT || 9100);
  registry.describe('unilib_http_requests_total', 'Số yêu cầu HTTP theo mẫu đường dẫn và nhóm mã trả về');
  registry.describe('unilib_http_request_duration_seconds', 'Thời gian xử lý yêu cầu HTTP');
  registry.describe('unilib_job_runs_total', 'Số lượt chạy việc nền theo kết quả');
  registry.describe('unilib_job_last_success_timestamp_seconds', 'Lần chạy thành công gần nhất của việc nền');
  registry.describe('unilib_dependency_up', '1 nếu phụ thuộc trả lời ở lần kiểm gần nhất');
  registry.describe('unilib_process_heap_bytes', 'Bộ nhớ heap đang dùng');

  // Đo yêu cầu: một chỗ chung cho Fastify và Next.js. Nhãn không chứa người dùng, mã sinh viên, chuỗi tìm kiếm.
  const emit = http.Server.prototype.emit as (this: http.Server, event: string | symbol, ...args: unknown[]) => boolean;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event === 'request') {
      const [request, response] = args as [http.IncomingMessage, http.ServerResponse];
      if (request.socket.localPort !== opsPort) {
        const start = process.hrtime.bigint();
        response.once('close', () => {
          const route = routeOf(request.url ?? '/');
          const klass = `${Math.floor(response.statusCode / 100)}xx`;
          registry.inc('unilib_http_requests_total', { service, method: request.method ?? '?', route, status_class: klass });
          registry.observe('unilib_http_request_duration_seconds', Number(process.hrtime.bigint() - start) / 1e9, { service, route });
        });
      }
    }
    return emit.call(this, event, ...args);
  } as typeof http.Server.prototype.emit;

  setInterval(() => registry.set('unilib_process_heap_bytes', process.memoryUsage().heapUsed, { service }), 10_000).unref();
  registry.set('unilib_process_heap_bytes', process.memoryUsage().heapUsed, { service });

  // Việc nền báo về đây (apps/api/src/jobs/job-runner.ts gọi qua Symbol.for, không phụ thuộc gói này).
  (globalThis as Record<symbol, unknown>)[Symbol.for('unilib.ops')] = {
    jobStarted(name: string, everyMs: number) {
      jobs.set(name, { lastOk: jobs.get(name)?.lastOk ?? null, startedAt: jobs.get(name)?.startedAt ?? Date.now(), everyMs });
    },
    jobDone(name: string, ok: boolean) {
      const job = jobs.get(name);
      registry.inc('unilib_job_runs_total', { job: name, result: ok ? 'ok' : 'error' });
      if (!ok || !job) return;
      jobs.set(name, { ...job, lastOk: Date.now() });
      registry.set('unilib_job_last_success_timestamp_seconds', Date.now() / 1000, { job: name });
    },
  };

  startOpsServer({ service, registry, checks: checksFor(service), jobs }, opsPort);
}
export {};
