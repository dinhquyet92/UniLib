// Chạy bản build của ứng dụng thủ thư với API thật, Valkey thật và máy chủ định danh giả: ai vào được,
// phiên có tách khỏi cổng bạn đọc không, tạo và công bố một cuốn sách tới khi bạn đọc tìm thấy.
// Cuối cùng là trọn luồng từ thủ thư tới bạn đọc (tron-luong.mjs) và mượn trả bản in (muon-tra.mjs). Do scripts/thu-chay.sh gọi.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestIdp } from '@unilib/test-idp';
import { hocLieu } from './hoc-lieu.mjs';
import { muonTra } from './muon-tra.mjs';
import { tronLuong } from './tron-luong.mjs';

const PORT = 3996;
const WEB = ['lib.truong3.example', 'lib.truong4.example'];
const [A, B] = WEB.map((host) => `admin.${host}`);
const slugs = [process.env.MA_3, process.env.MA_4];
const idp = await TestIdp.start({ 'admin-1': 'bi-mat-1', 'admin-2': 'bi-mat-2', 'web-1': 'bi-mat-web' });
const secrets = process.env.SECRETS_DIR; // chung với API và worker mà thu-chay.sh đang chạy
const sql = (text) =>
  execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', process.env.TEST_DB, '-c', text], { encoding: 'utf8' });
for (const n of [1, 2]) {
  const slug = slugs[n - 1];
  const tenant = `FROM tenancy.tenant WHERE slug = '${slug}'`;
  const config = {
    issuer: idp.issuer, web_client_id: `web-${n}`, admin_client_id: `admin-${n}`, code_claim: 'student_code', second_factors: ['totp'],
  };
  sql(`INSERT INTO tenancy.integration (tenant_id, kind, config) SELECT id, 'oidc', '${JSON.stringify(config)}' ${tenant}`);
  sql(`INSERT INTO iam.library (tenant_id, code, name) SELECT id, 'CS1', '{"vi":"Cơ sở chính"}' ${tenant}`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name)
       SELECT id, code, p.name || ' trường ${n}' FROM tenancy.tenant, (VALUES ('TT-1', 'Thủ thư'), ('SV-1', 'Bạn đọc')) p(code, name)
        WHERE slug = '${slug}'`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT p.tenant_id, p.id, 'cataloger' FROM iam.person p JOIN tenancy.tenant t ON t.id = p.tenant_id
        WHERE t.slug = '${slug}' AND p.external_id = 'TT-1'`);
  mkdirSync(join(secrets, slug));
  writeFileSync(join(secrets, slug, 'oidc-admin'), `bi-mat-${n}\n`);
}

const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, SECRETS_DIR: secrets, ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

/** Gọi như trình duyệt mở tên miền đó. jar: cookie của tên miền. */
function open(host, path, jar = new Map(), { method = 'GET', headers = {}, body, base = { port: PORT, host: '127.0.0.1' } } = {}) {
  return new Promise((resolve, reject) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    request({ ...base, path, method, headers: { host, ...(cookie && { cookie }), ...headers } }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (part) => (text += part));
      response.on('end', () => {
        for (const line of response.headers['set-cookie'] ?? []) {
          const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
          if (/Max-Age=0/.test(line)) jar.delete(name);
          else jar.set(name, value);
        }
        resolve({ status: response.statusCode, location: response.headers.location, text });
      });
    })
      .on('error', reject)
      .end(body);
  });
}
async function login(host, user) {
  const jar = new Map();
  idp.user = { sub: randomUUID(), ...user };
  const start = await open(host, '/api/auth/login?ve=/bien-muc', jar);
  const back = new URL((await fetch(start.location, { redirect: 'manual' })).headers.get('location'));
  assert.equal(back.host, host);
  return { jar, end: await open(host, back.pathname + back.search, jar) };
}
const write = (host, jar, method, path, body, headers = {}) =>
  open(host, `/api/bien-muc/${path}`, jar, {
    method,
    headers: { origin: `http://${host}`, 'x-unilib': '1', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

// Hồ sơ gắn với tài khoản đăng nhập đầu tiên, nên mỗi người giữ một tài khoản.
const staff = { sub: randomUUID(), code: 'TT-1', amr: ['totp'] };
const borrower = { sub: randomUUID(), code: 'SV-1' };

try {
  for (let i = 0; ; i++) {
    try {
      await open(A, '/');
      break;
    } catch (error) {
      if (i > 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  assert.equal((await open('la.example', '/')).status, 404);
  assert.match((await open(A, '/bien-muc')).location, /\/api\/auth\/login/);
  assert.equal((await open(A, '/api/bien-muc/records')).status, 401);

  const weak = await login(A, { code: 'TT-1' });
  assert.match(weak.end.location, /thieu-buoc-hai/);
  assert.equal((await open(A, '/api/bien-muc/records', weak.jar)).status, 401);
  console.log('Quản trị: thiếu bước xác thực thứ hai thì không vào được');

  const reader = await login(A, { ...borrower, amr: ['totp'] });
  assert.equal((await open(A, '/bien-muc', reader.jar)).location, '/');
  assert.match((await open(A, '/', reader.jar)).text, /chưa được phân quyền biên mục, mượn trả, luận văn, học liệu, quản lý tài khoản bạn đọc hay quản trị trường/);
  assert.equal((await open(A, '/api/bien-muc/records', reader.jar)).status, 403);
  console.log('Quản trị: bạn đọc không có vai trò biên mục thì bị từ chối');

  const [a, b] = [await login(A, staff), await login(B, { code: 'TT-1', amr: ['totp'] })];
  assert.equal(a.end.location, `http://${A}/bien-muc`);
  assert.match((await open(A, '/bien-muc', a.jar)).text, /Thủ thư trường 1/);
  assert.equal((await open(B, '/api/bien-muc/records', a.jar)).status, 401);
  const asWeb = new Map([...a.jar].map(([name, value]) => [name.replace('admin', 'web'), value]));
  assert.equal((await open(A, '/api/bien-muc/records', asWeb)).status, 401);
  console.log('Quản trị: phiên tách theo trường và tách khỏi cổng bạn đọc');

  const form = {
    kind: 'book', title: 'Cơ học lượng tử nhập môn', subtitle: null, language: 'vi', publisher: null, publishedYear: 2021,
    abstract: { vi: null, en: null }, contributors: [{ name: 'Lê Thị Mẫu', role: 'author' }], subjects: [], isbn: ['978-0-306-40615-7'], issn: [], doi: [],
  };
  assert.equal((await write(A, a.jar, 'POST', 'records', { form }, { origin: 'http://xau.example' })).status, 403);
  assert.equal((await write(A, a.jar, 'POST', 'records', { form }, { 'x-unilib': '' })).status, 403);
  for (const [method, path] of [['PUT', `uploads/${randomUUID()}/parts/1`], ['POST', `digital-objects/${randomUUID()}/close`], ['PUT', `digital-objects/${randomUUID()}/policy`]]) {
    assert.equal((await write(A, a.jar, method, path, {}, { origin: 'http://xau.example' })).status, 403);
  }
  assert.equal((await open(A, '/api/bien-muc/..%2f..%2fme', a.jar)).status, 404);
  console.log('Quản trị: trang khác gửi hộ yêu cầu ghi thì bị chặn');

  const made = await write(A, a.jar, 'POST', 'records', { form });
  assert.equal(made.status, 201, made.text);
  const record = JSON.parse(made.text);
  const find = async (host) => {
    const { hostname, port } = new URL(process.env.API_URL);
    const { status, text } = await open(host, '/v1/search?q=co+hoc+luong+tu', new Map(), { base: { host: hostname, port } });
    assert.ok(status === 200 || status === 503, text); // 503: trường mới, chưa có chỉ mục
    return text.includes(record.id);
  };
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(await find(WEB[0]), false, 'bản nháp lộ ra cổng');
  assert.equal((await open(B, `/bien-muc/${record.id}`, b.jar)).status, 404);
  const editor = (await open(A, `/bien-muc/${record.id}`, a.jar)).text;
  assert.match(editor, /Bản nháp/);
  assert.match(editor, /value="learning_object">Học liệu điện tử</);
  assert.match(editor, /value="learning_resource">Khoá học trực tuyến</);
  assert.equal((await write(A, a.jar, 'PUT', `records/${record.id}/visibility`, { visibility: 'public', version: record.version })).status, 200);
  for (let i = 0; !(await find(WEB[0])); i++) {
    assert.ok(i < 60, 'công bố rồi mà bạn đọc không tìm thấy');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(await find(WEB[1]), false);
  console.log('Quản trị: nháp thì bạn đọc không thấy, công bố xong thì tìm thấy, trường khác không thấy');

  await tronLuong({ web: WEB[0], admin: A, adminPort: PORT, slug: slugs[0], secrets, sql, idp, staff, borrower });
  await hocLieu({ web: WEB[0], admin: A, adminPort: PORT, slug: slugs[0], secrets, sql, idp, staff, borrower });
  await muonTra({ web: WEB[0], admin: A, adminPort: PORT, slug: slugs[0], secrets, sql, idp, staff, borrower });
} finally {
  server.kill();
  await idp.stop();
}
