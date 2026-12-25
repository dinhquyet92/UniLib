// Kiểm đo đạc trên bản build thật: một traceId đi từ cổng web qua API tới SQL, và không thứ gì đã xuất
// chứa chuỗi tìm kiếm, mã sinh viên, họ tên, token hay địa chỉ đầy đủ. Bộ thu OTLP giả chạy ngay trong tệp này.
//   pnpm build && node ops/otel/kiem-trace.mjs
// Cần dịch vụ của compose.yaml (PostgreSQL, Valkey, OpenSearch) và cổng 4301-4305 trống.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestIdp } from '../../packages/test-idp/dist/index.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const [API, WEB, COLLECTOR, MEDIA] = [4301, 4302, 4303, 4304];
const HOST = 'lib.truong1.example';
process.env.PGHOST ||= '127.0.0.1';
process.env.PGUSER ||= 'postgres';
process.env.PGPASSWORD ||= 'postgres';
const db = `unilib_otel_${process.pid}`;
const slug = `otel${process.pid}`;
const psql = (database, text) => execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', database, '-c', text], { encoding: 'utf8' });

const spans = [];
const payloads = [];
const collector = createServer((incoming, response) => {
  const chunks = [];
  incoming.on('data', (chunk) => chunks.push(chunk));
  incoming.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    payloads.push(text);
    if (incoming.url === '/v1/traces') {
      for (const { resource, scopeSpans } of JSON.parse(text).resourceSpans) {
        const service = resource.attributes.find(({ key }) => key === 'service.name')?.value.stringValue;
        for (const { spans: list } of scopeSpans) {
          for (const span of list) {
            spans.push({ ...span, service, attributes: Object.fromEntries(span.attributes.map(({ key, value }) => [key, Object.values(value)[0]])) });
          }
        }
      }
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
});

const secrets = mkdtempSync(join(tmpdir(), 'unilib-otel-'));
const processes = [];
let idp;
function run(app, args, env) {
  const child = spawn(process.execPath, ['--import', '@unilib/telemetry/register', ...args], {
    cwd: join(root, 'apps', app),
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${COLLECTOR}`,
      OTEL_BSP_SCHEDULE_DELAY: '500',
      OTEL_METRIC_EXPORT_INTERVAL: '1000',
      NEXT_TELEMETRY_DISABLED: '1',
      SECRETS_DIR: secrets,
      ALLOW_HTTP: '1',
      ...env,
    },
  });
  processes.push(child);
  return child;
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { host: HOST, ...headers } }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (part) => (text += part));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
    }).on('error', reject).end();
  });
}
async function until(what, check) {
  for (let i = 0; i < 100; i++) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Quá lâu: ${what}`);
}
const cookies = (jar, response) => {
  for (const line of response.headers['set-cookie'] ?? []) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
    jar.set(name, value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
};

try {
  await new Promise((resolve) => collector.listen(COLLECTOR, '127.0.0.1', resolve));
  idp = await TestIdp.start({ 'web-1': 'bi-mat-1' });
  psql('postgres', `CREATE DATABASE ${db}`);
  execFileSync(process.execPath, [join(root, 'scripts/db.mjs'), 'apply', db], { stdio: ['ignore', 'ignore', 'inherit'] });
  execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', db, '-v', `ma=${slug}`, '-v', 'ten=Trường đo đạc',
    '-v', `ten_mien=${HOST}`, '-f', join(root, 'docs/database/seed-truong-dau-tien.sql')], { stdio: ['ignore', 'ignore', 'inherit'] });
  const tenant = `FROM tenancy.tenant WHERE slug = '${slug}'`;
  psql(db, `INSERT INTO tenancy.integration (tenant_id, kind, config)
    SELECT id, 'oidc', '${JSON.stringify({ issuer: idp.issuer, web_client_id: 'web-1', code_claim: 'student_code' })}' ${tenant}`);
  psql(db, `INSERT INTO iam.person (tenant_id, external_id, full_name) SELECT id, 'MASV-BIMAT-77', 'Nguyễn Văn Bí Mật' ${tenant}`);
  mkdirSync(join(secrets, slug));
  writeFileSync(join(secrets, slug, 'oidc-web'), 'bi-mat-1\n');
  const password = randomBytes(12).toString('hex');
  psql(db, `CREATE ROLE ${db} LOGIN PASSWORD '${password}' IN ROLE unilib_app; CREATE ROLE ${db}_w LOGIN PASSWORD '${password}' IN ROLE unilib_worker`);
  const url = (role) => `postgres://${role}:${password}@127.0.0.1:${process.env.PGPORT || 5432}/${db}`;

  const openSearch = process.env.OPENSEARCH_URL || 'http://127.0.0.1:9200';
  run('api', ['dist/main.js'], { PORT: String(API), DATABASE_URL: url(db), OPENSEARCH_URL: openSearch, TRUSTED_PROXIES: '127.0.0.1', MEDIA_GATEWAY_KEY: 'k'.repeat(48) });
  run('api', ['dist/worker.js'], { DATABASE_URL: url(`${db}_w`), OPENSEARCH_URL: openSearch });
  run('web', ['node_modules/next/dist/bin/next', 'start', '-p', String(WEB), '-H', '127.0.0.1'], { API_URL: `http://127.0.0.1:${API}` });
  run('media-gateway', ['dist/main.js'], { PORT: String(MEDIA), API_URL: `http://127.0.0.1:${API}`, MEDIA_GATEWAY_KEY: 'k'.repeat(48), S3_ENDPOINT: 'http://127.0.0.1:8333' });
  await until('API và cổng web khởi động', async () => (await get(API, '/healthz')).status === 200 && (await get(WEB, '/vi')).status > 0 && (await get(MEDIA, '/healthz')).status === 200);

  // Đăng nhập thật để có tên, mã sinh viên, cookie và token đi qua hệ thống.
  const jar = new Map();
  idp.user = { sub: randomUUID(), code: 'MASV-BIMAT-77' };
  const start = await get(WEB, '/api/auth/login?ve=/tai-khoan');
  cookies(jar, start);
  const back = new URL((await fetch(start.headers.location, { redirect: 'manual' })).headers.get('location'));
  const end = await get(WEB, back.pathname + back.search, { cookie: cookies(jar, start) });
  assert.match((await get(WEB, '/tai-khoan', { cookie: cookies(jar, end) })).text, /Nguyễn Văn Bí Mật/);

  // traceId do phía gọi đặt phải đi suốt tới SQL.
  const traceId = randomBytes(16).toString('hex');
  await get(WEB, '/vi/tim-kiem?q=chuyenrieng+tuyetmat', { traceparent: `00-${traceId}-${'1'.repeat(16)}-01`, 'user-agent': 'trinh-duyet-bimat' });
  await get(API, '/v1/handles/20.500.99999/987654', {});
  await get(MEDIA, `/d/${randomUUID()}?ve=vebimatvebimat`);

  const mine = () => spans.filter((span) => span.traceId === traceId);
  await until('span của một yêu cầu tìm kiếm', async () => {
    const services = new Set(mine().map(({ service }) => service));
    return services.has('unilib-web') && mine().some((s) => s.service === 'unilib-api' && s.attributes['http.route']) && mine().some((s) => s.attributes['db.query.text']);
  });
  await new Promise((resolve) => setTimeout(resolve, 2500)); // chờ nốt lượt xuất sau cùng

  const trace = mine();
  console.log(`Trace ${traceId}:`);
  for (const span of trace) console.log(`  ${span.service.padEnd(12)} ${span.name}`);
  const search = trace.find((s) => s.service === 'unilib-api' && s.attributes['http.route'] === '/v1/search');
  assert.ok(search, 'API không có span /v1/search trong trace');
  assert.ok(trace.some((s) => s.service === 'unilib-api' && s.attributes['db.query.text']?.includes('$1')), 'thiếu span SQL');

  const all = payloads.join('\n');
  for (const secret of ['chuyenrieng', 'tuyetmat', 'MASV-BIMAT-77', 'Bí Mật', 'trinh-duyet-bimat', 'vebimat', '987654', 'bi-mat-1', password, 'Bearer ', idp.user.sub]) {
    assert.ok(!all.includes(secret), `dữ liệu đã xuất chứa "${secret}"`);
  }
  const workerNoise = spans.filter((s) => s.service === 'unilib-worker');
  console.log(`Đã nhận ${spans.length} span; worker (không có yêu cầu nào): ${workerNoise.length} span`);
  console.log(`Metric: ${payloads.some((p) => p.includes('resourceMetrics')) ? 'đã nhận' : 'CHƯA nhận'}`);
  assert.ok(payloads.some((p) => p.includes('http.server.request.duration')), 'thiếu metric thời gian yêu cầu');
  console.log('ĐẠT: một traceId từ cổng web tới SQL; không có chuỗi tìm kiếm, danh tính hay bí mật trong dữ liệu xuất ra');
} finally {
  for (const child of processes) child.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  collector.closeAllConnections();
  collector.close();
  await idp?.stop();
  await fetch(`${process.env.OPENSEARCH_URL || 'http://127.0.0.1:9200'}/${slug}-instance-v1,${slug}-pages-v1?ignore_unavailable=true`, { method: 'DELETE' }).catch(() => {});
  psql('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  psql('postgres', `DROP ROLE IF EXISTS ${db}, ${db}_w`);
  rmSync(secrets, { recursive: true, force: true });
}
