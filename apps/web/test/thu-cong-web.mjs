// Chạy bản build của cổng web với API thật, Valkey thật và máy chủ định danh giả:
// đăng nhập ở hai trường, dùng chéo cookie, đăng xuất, tìm tài liệu. Do scripts/thu-chay.sh gọi.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestIdp } from '@unilib/test-idp';
import { docOnline } from './doc-online.mjs';
import { toanVan } from './toan-van.mjs';

const PORT = 3998;
const A = 'lib.truong1.example';
const B = 'lib.truong2.example';
const idp = await TestIdp.start({ 'web-1': 'bi-mat-1', 'web-2': 'bi-mat-2' });
const slugs = [process.env.MA_1, process.env.MA_2];
const secrets = process.env.SECRETS_DIR; // chung với API và worker mà thu-chay.sh đang chạy
const sql = (text) =>
  execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', process.env.TEST_DB, '-c', text], { encoding: 'utf8' });
for (const n of [1, 2]) {
  const slug = slugs[n - 1];
  const config = { issuer: idp.issuer, web_client_id: `web-${n}`, code_claim: 'student_code' };
  sql(`INSERT INTO tenancy.integration (tenant_id, kind, config)
       SELECT id, 'oidc', '${JSON.stringify(config)}' FROM tenancy.tenant WHERE slug = '${slug}'`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name)
       SELECT id, 'SV-1', 'Bạn đọc trường ${n}' FROM tenancy.tenant WHERE slug = '${slug}'`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name)
       SELECT id, 'SV-2', 'Bạn đọc thứ hai' FROM tenancy.tenant WHERE slug = '${slug}'`);
  mkdirSync(join(secrets, slug));
  // Worker đang chạy phải tự đưa tài liệu này vào chỉ mục.
  sql(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
       SELECT id, 'book', 'Giải tích của trường ${n}', 'public', now() FROM tenancy.tenant WHERE slug = '${slug}'`);
  sql(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
       SELECT id, 'learning_object', 'Giải tích: bài tập tương tác', 'public', now() FROM tenancy.tenant WHERE slug = '${slug}'`);
  writeFileSync(join(secrets, slug, 'oidc-web'), `bi-mat-${n}\n`);
}

const web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, SECRETS_DIR: secrets, ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

/** Gọi cổng web như trình duyệt mở tên miền đó. jar: cookie của tên miền. */
function open(host, path, jar = new Map(), { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    request(
      { port: PORT, host: '127.0.0.1', path, method, headers: { host, ...(cookie && { cookie }), ...headers } },
      (response) => {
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
      },
    )
      .on('error', reject)
      .end(body);
  });
}
async function login(host, jar) {
  const start = await open(host, '/api/auth/login?ve=/tai-khoan', jar);
  const back = await fetch(start.location, { redirect: 'manual' });
  const url = new URL(back.headers.get('location'));
  assert.equal(url.host, host);
  return open(host, url.pathname + url.search, jar);
}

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
  assert.equal((await open(A, '/tai-khoan')).status, 307);

  const reader = randomUUID();
  idp.user = { sub: reader, code: 'SV-1' };
  const [jarA, jarB] = [new Map(), new Map()];
  assert.equal((await login(A, jarA)).location, `http://${A}/tai-khoan`);
  await login(B, jarB);
  assert.match((await open(A, '/tai-khoan', jarA)).text, /Bạn đọc trường 1/);
  assert.match((await open(B, '/tai-khoan', jarB)).text, /Bạn đọc trường 2/);
  console.log('Đăng nhập qua cổng web: đúng người ở cả hai trường');

  assert.equal((await open(B, '/tai-khoan', new Map(jarA))).status, 307);
  console.log('Cookie trường 1 mang sang trường 2: bị từ chối');

  const pages = await Promise.all(
    Array.from({ length: 200 }, async (_, i) => {
      const [host, jar, own, other] = i % 2 ? [A, jarA, '1', '2'] : [B, jarB, '2', '1'];
      const { text } = await open(host, i % 4 < 2 ? '/' : '/tai-khoan', new Map(jar));
      return text.includes(`Bạn đọc trường ${own}`) && !text.includes(`Bạn đọc trường ${other}`);
    }),
  );
  assert.ok(pages.every(Boolean));
  console.log('200 trang xen kẽ hai trường: không trang nào lẫn');

  idp.user = { sub: randomUUID(), code: 'KHONG-CO' };
  const guest = new Map();
  await login(A, guest);
  assert.match((await open(A, '/tai-khoan', guest)).text, /tư cách khách/);

  const old = new Map(jarA);
  const out = (origin) => open(A, '/api/auth/logout', jarA, { method: 'POST', headers: { origin } });
  assert.equal((await out('http://xau.example')).status, 403);
  assert.match((await out(`http://${A}`)).location, /oidc\/logout/);
  assert.equal((await open(A, '/tai-khoan', old)).status, 307);
  assert.equal((await open(B, '/tai-khoan', jarB)).status, 200);
  console.log('Đăng xuất: mất phiên ở trường 1, trường 2 không bị ảnh hưởng');

  const find = async (host) => {
    for (let i = 0; i < 60; i++) {
      const { text } = await open(host, '/vi/tim-kiem?q=giai+tich');
      if (text.includes('Bộ lọc') && text.includes('/vi/tai-lieu/') && text.includes('bai-tap-tuong-tac')) return text;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Worker không đưa tài liệu của ${host} vào chỉ mục`);
  };
  const [inA, inB] = [await find(A), await find(B)];
  assert.ok(!inA.includes('của trường 2') && !inB.includes('của trường 1'));
  assert.ok(inA.includes('Học liệu điện tử, khoá học') && inA.includes('Học liệu điện tử</'), 'thiếu nhãn loại tài liệu mới');
  const link = /\/vi\/tai-lieu\/[0-9a-z/-]+/.exec(inA)[0];
  assert.match((await open(A, link)).text, /application\/ld\+json/);
  assert.equal((await open(B, link)).status, 404);
  assert.equal((await open(A, link.replace(/[^/]+$/, 'nhan-de-cu'))).status, 308);
  console.log('Tìm không dấu qua cổng web: đúng tài liệu từng trường; mở chéo trường: 404');

  // Hai ngôn ngữ (docs/dac-ta/giao-dien-thong-nhat.md mục 7): tiền tố đường dẫn, cookie, và ngôn ngữ lạ thì 404.
  const en = await open(A, '/en/tim-kiem?q=giai+tich');
  assert.equal(en.status, 200);
  assert.match(en.text, /<html lang="en"/);
  assert.ok(en.text.includes('Learning objects') === false && en.text.includes('E-learning, courses') && en.text.includes('documents'), 'trang kết quả tiếng Anh chưa có chuỗi tiếng Anh');
  assert.ok(en.text.includes('/en/tai-lieu/'), 'liên kết tài liệu phải giữ ngôn ngữ');
  const enDoc = await open(A, link.replace('/vi/', '/en/'));
  assert.equal(enDoc.status, 200);
  assert.match(enDoc.text, /Ways to read/);
  assert.equal((await open(A, '/fr/tim-kiem?q=x')).status, 404);
  const prefs = new Map();
  const swap = await open(A, `/api/lang?to=en&back=${encodeURIComponent('/vi/tim-kiem?q=x')}`, prefs);
  assert.equal(swap.status, 303);
  assert.equal(swap.location, '/en/tim-kiem?q=x');
  assert.match((await open(A, '/', prefs)).text, /Find books, theses/);
  assert.equal((await open(A, `/api/lang?to=en&back=${encodeURIComponent('//evil.example')}`)).location, '/');
  console.log('Hai ngôn ngữ: /en có chuỗi tiếng Anh, giữ ngôn ngữ ở liên kết; cookie đổi cả trang chủ; ngôn ngữ lạ 404; không chuyển hướng ra ngoài');

  const ask = (origin) => open(A, '/api/doc/open', jarB, { method: 'POST', headers: origin && { origin }, body: JSON.stringify({ objectId: randomUUID() }) });
  assert.deepEqual([(await ask()).status, (await ask('http://xau.example')).status, (await ask(`http://${A}`)).status], [403, 403, 404]);

  const subjects = {};
  const context = {
    hosts: [A, B], slugs, secrets, sql, idp, port: PORT,
    signIn: (code) => ({ sub: (subjects[code] ??= code === 'SV-1' ? reader : randomUUID()), code }),
  };
  await docOnline(context);
  await toanVan(context); // OCR và tìm trong toàn văn, docs/16
} finally {
  web.kill();
  await idp.stop();
}
