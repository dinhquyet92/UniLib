// Thử lớp đệm offline (src/lib/offline) trong trình duyệt thật với cổng media và API giả (theo hợp đồng ở
// docs/dac-ta/doc-offline.md mục 6). Không cần dịch vụ nào chạy. Mã TypeScript được bỏ kiểu tại chỗ, không qua next build.
//   node test/doc-offline-mock.mjs            CHROMIUM_PATH: trình duyệt cần dùng
import assert from 'node:assert/strict';
import { createCipheriv, createPublicKey, createHmac, randomBytes, verify } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const lib = (name) => fileURLToPath(new URL(`../src/lib/offline/${name}.ts`, import.meta.url));
const PAGE_BYTES = 1024 * 1024; // mỗi trang giả 1 MB để thử xoá cuốn cũ mà không cần hàng trăm MB thật
const master = randomBytes(32);
const state = { devices: [], requests: [], pageRequests: 0, nonces: new Set() };

const body = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(c.length ? JSON.parse(Buffer.concat(c)) : {})); });
const json = (res, status, o = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
const ticketOf = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
const cacheKey = (device, file) => createHmac('sha256', master).update(`${device}|${file}`).digest();
function encrypt(key, plain, aad) {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([Buffer.from([1]), nonce, c.update(plain), c.final(), c.getAuthTag()]);
}

/** Cổng media và API giả. Vé là chính mã tệp, cho đơn giản. */
async function mock(req, res, url) {
  const p = url.pathname;
  if (req.method === 'POST' && p === '/v1/cache/challenge') { const n = randomBytes(8).toString('hex'); state.nonces.add(n); return json(res, 200, { nonce: n }); }
  if (req.method === 'POST' && p === '/v1/cache/unlock') {
    const b = await body(req);
    const d = state.devices.find((x) => x.id === b.deviceId);
    if (!d) return json(res, 403, { reason: 'device_unknown' });
    if (d.revoked) return json(res, 403, { reason: 'device_revoked' });
    if (!state.nonces.delete(b.nonce)) return json(res, 400, { reason: 'bad_nonce' });
    const ok = verify('sha256', Buffer.from(`unlock|${b.nonce}|${b.seq}`), { key: createPublicKey({ key: d.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(b.sig, 'base64'));
    if (!ok) return json(res, 403, { reason: 'bad_signature' });
    if (b.seq !== d.seq) { d.revoked = true; return json(res, 409, { reason: 'fork_detected' }); }
    d.seq++;
    const file = ticketOf(req);
    return json(res, 200, { key: cacheKey(d.id, file).toString('base64'), keyVersion: 1, fileId: file, nextSeq: d.seq, maxMb: 2048 });
  }
  if (req.method === 'GET' && p.startsWith('/v1/page/')) {
    const device = url.searchParams.get('device');
    const page = Number(p.split('/').at(-1));
    state.pageRequests++;
    const file = ticketOf(req);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    return res.end(encrypt(cacheKey(device, file), randomBytes(PAGE_BYTES), `cache:${file}:${page}:${device}`));
  }
  if (p === '/api/thiet-bi' && req.method === 'POST') {
    const b = await body(req);
    const mine = state.devices.filter((d) => !d.revoked);
    if (mine.length >= 3) return json(res, 409, { reason: 'too_many' });
    const d = { id: crypto.randomUUID(), jwk: b.publicKey, name: b.name, seq: 1, primary: mine.length === 0, revoked: false };
    state.devices.push(d);
    return json(res, 200, { status: 'active', id: d.id, seq: 1, primary: d.primary });
  }
  if (p === '/api/thiet-bi' && req.method === 'GET') {
    const list = state.devices.filter((d) => !d.revoked).map((d) => ({ id: d.id, name: d.name, primary: d.primary, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() }));
    return json(res, 200, { enabled: true, limit: 3, devices: list, requests: [], reset: null });
  }
  if (p === '/api/thiet-bi/events' && req.method === 'POST') { state.events = [...(state.events ?? []), ...(await body(req)).events]; return json(res, 200); }
  if (req.method === 'POST' && p === '/__revoke') { state.devices.forEach((d) => (d.revoked = true)); return json(res, 200); }
  res.writeHead(404); res.end();
}

// Bỏ kiểu TypeScript của lib/offline (Node 22.13+) thành mô-đun JS cho trình duyệt.
const MODULES = {};
for (const name of ['block', 'cache', 'device', 'policy', 'store']) {
  MODULES[name] = stripTypeScriptTypes(readFileSync(lib(name), 'utf8'), { mode: 'transform' })
    .replace(/from '\.\/(\w+)'/g, "from './$1.js'");
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = /^\/m\/(\w+)\.js$/.exec(url.pathname);
  if (m && MODULES[m[1]]) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(MODULES[m[1]]); }
  if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>t</title>'); }
  try { await mock(req, res, url); } catch (e) { console.error(e); res.writeHead(500); res.end(); }
}).listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://localhost:${server.address().port}`;
const profile = mkdtempSync(join(tmpdir(), 'offline-mock-'));
const context = await chromium.launchPersistentContext(profile, { headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
const page = context.pages()[0] ?? await context.newPage();
const results = [];
const check = (name, ok, note = '') => { results.push({ name, ok }); console.log(ok ? 'đạt  ' : 'HỎNG ', name, note); };

try {
  await page.goto(base);
  /** Chạy trong trang: nạp mô-đun, dựng cổng media giả bằng fetch cùng nguồn. */
  const inPage = (fn, arg) => page.evaluate(`(async () => { const M = { cache: await import('/m/cache.js'), device: await import('/m/device.js'), store: await import('/m/store.js'), policy: await import('/m/policy.js') };
    const io = (file) => ({ gateway: (path, body) => fetch(path, { method: 'POST', headers: { authorization: 'Bearer ' + file, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) }), ticket: () => file });
    const arg = ${JSON.stringify(arg ?? null)};
    return (${fn})(M, io, arg); })()`);

  const reg = await inPage(`async (M) => M.device.registerThisDevice('laptop')`);
  check('đăng ký máy đầu tiên thành máy chính', reg.status === 'active' && reg.primary);

  const first = await inPage(`async (M, io) => {
    const u = await M.cache.PageCache.unlock('file-A', 'Sách A', 300, io('file-A'));
    if (!u.ok) return { unlock: u.reason };
    const miss = await u.cache.get(1);
    const r = await fetch('/v1/page/1?cache=1&device=' + u.cache.deviceId, { headers: { authorization: 'Bearer file-A' } });
    const buf = await r.arrayBuffer();
    const blob = await u.cache.open(buf, 1);
    const saved = await u.cache.put(1, buf);
    const hit = await u.cache.get(1);
    const wrongPage = await u.cache.open(buf, 2);
    return { miss, opened: blob?.size, saved, hit: hit?.size, wrongPage, usage: (await M.cache.usage()).used, len: buf.byteLength };
  }`);
  check('mở khoá, tải một trang mã hoá, giải mã, lưu, đọc lại từ đệm', first.miss === null && first.opened === PAGE_BYTES && first.saved && first.hit === PAGE_BYTES, JSON.stringify(first));
  check('bản mã của trang này không giải mã được thành trang khác', first.wrongPage === null);
  check('số byte đã dùng do app tự đếm khớp độ dài bản mã', first.usage === first.len, `${first.usage} so với ${first.len}`);

  const before = state.pageRequests;
  await page.reload();
  const again = await inPage(`async (M, io) => { const u = await M.cache.PageCache.unlock('file-A', 'Sách A', 300, io('file-A')); return u.ok ? (await u.cache.get(1))?.size ?? null : u.reason; }`);
  check('đóng/mở lại trang: trang đọc từ đệm, không tải lại từ cổng', again === PAGE_BYTES && state.pageRequests === before, `yêu cầu thêm: ${state.pageRequests - before}`);

  // Đầy mức tối đa: cuốn A (60 MB) rồi cuốn B (60 MB) với mức 100 MB thì cuốn A bị xoá nguyên cuốn.
  const evict = await inPage(`async (M, io) => {
    await M.store.setSettings({ limitMb: 100 });
    const fill = async (file, title, from, n) => {
      const u = await M.cache.PageCache.unlock(file, title, 300, io(file));
      if (!u.ok) return u.reason;
      for (let p = from; p < from + n; p++) {
        const buf = await (await fetch('/v1/page/' + p + '?cache=1&device=' + u.cache.deviceId, { headers: { authorization: 'Bearer ' + file } })).arrayBuffer();
        await u.cache.put(p, buf);
      }
      await u.cache.close(file);
      return 'ok';
    };
    const a = await fill('file-A', 'Sách A', 2, 59);
    await new Promise((r) => setTimeout(r, 30));
    const b = await fill('file-B', 'Sách B', 1, 60);
    const books = (await M.store.listBooks()).map((x) => ({ id: x.fileId, mb: Math.round(x.bytes / 1048576) }));
    const u = await M.cache.PageCache.unlock('file-A', 'Sách A', 300, io('file-A'));
    return { a, b, books, aStill: u.ok ? !!(await u.cache.get(2)) : u.reason };
  }`);
  check('đầy mức tối đa: tự xoá nguyên cuốn lâu không đọc nhất, giữ cuốn đang đọc', evict.a === 'ok' && evict.b === 'ok' && evict.books.length === 1 && evict.books[0].id === 'file-B' && evict.aStill === false, JSON.stringify(evict));

  const stale = await inPage(`async (M, io) => {
    await M.store.kvSet('lastOnline', Date.now() - 31 * 86400000);
    const u = await M.cache.PageCache.unlock('file-B', 'Sách B', 300, io('file-B'));
    return { ok: u.ok, books: (await M.store.listBooks()).length, got: u.ok ? await u.cache.get(1) : null };
  }`);
  check('quá 30 ngày không gặp mạng: đệm bị xoá ở lần mở sau, rồi mở khoá bình thường', stale.ok && stale.books === 0 && stale.got === null, JSON.stringify(stale));

  await inPage(`async (M, io) => { const u = await M.cache.PageCache.unlock('file-B', 'Sách B', 300, io('file-B')); const buf = await (await fetch('/v1/page/1?cache=1&device=' + u.cache.deviceId, { headers: { authorization: 'Bearer file-B' } })).arrayBuffer(); await u.cache.put(1, buf); }`);
  await fetch(`${base}/__revoke`, { method: 'POST' });
  const revoked = await inPage(`async (M, io) => {
    const u = await M.cache.PageCache.unlock('file-B', 'Sách B', 300, io('file-B'));
    return { reason: u.ok ? 'ok' : u.reason, device: await M.store.getDevice() ?? null, books: (await M.store.listBooks()).length };
  }`);
  check('thiết bị bị thu hồi: không mở khoá được, khoá máy và đệm bị xoá', revoked.reason === 'device_revoked' && revoked.device === null && revoked.books === 0, JSON.stringify(revoked));
} finally {
  await context.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
const failed = results.filter(({ ok }) => !ok);
console.log(`${results.length - failed.length}/${results.length} mục đạt`);
process.exit(failed.length ? 1 : 0);
