// Đóng vai LMS theo hợp đồng ở docs/08-tuong-thich-dspace.md: tìm, đọc tệp, hỏi quyền, rồi sinh viên bấm liên kết.
// Tên miền kho đứng sau một proxy nhỏ định tuyến như proxy thật (mục 8.2). Do doc-online.mjs gọi.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';

const REPO_PORT = Number(process.env.REPO_PORT);
const CONTENT = /^\/server\/api\/core\/bitstreams\/[^/?]+\/content$/;

/** Kho: chỉ đường dẫn phát tệp đi tới media-gateway, phần còn lại của /server tới API. Không gì khác lọt qua. */
export function startRepo() {
  const api = Number(new URL(process.env.API_URL).port);
  const server = createServer((incoming, outgoing) => {
    if (!incoming.url.startsWith('/server/') && incoming.url !== '/.well-known/unilib') return outgoing.writeHead(404).end();
    const port = CONTENT.test(incoming.url) ? Number(process.env.MEDIA_PORT) : api;
    const forward = request({ port, host: '127.0.0.1', path: incoming.url, method: incoming.method, headers: incoming.headers }, (reply) => {
      outgoing.writeHead(reply.statusCode, reply.headers);
      reply.pipe(outgoing);
    });
    forward.on('error', () => outgoing.destroy());
    incoming.pipe(forward);
  });
  return new Promise((resolve, reject) => server.once('error', reject).listen(REPO_PORT, '127.0.0.1', () => resolve(server)));
}

/** Như LMS: không theo chuyển hướng, chỉ chờ 10 giây. */
function call(address, { method = 'GET', headers = {} } = {}) {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, method, headers: { host: url.host, ...headers }, timeout: 10_000 }, (reply) => {
      const parts = [];
      reply.on('data', (part) => parts.push(part)).on('error', reject).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, body: Buffer.concat(parts) }));
    }).on('timeout', function () { this.destroy(new Error(`Quá 10 giây: ${address}`)); }).on('error', reject).end();
  });
}
async function json(address) {
  const { status, body } = await call(address);
  assert.equal(status, 200, `${address}: ${body}`);
  return JSON.parse(body);
}

export async function lms({ hosts: [A, B], port, pdf, open, read, embargo, visitor, idp, signIn }) {
  const rest = `http://kho.${A}:${REPO_PORT}/server`;
  const web = `http://${A}:${port}`;
  const root = await json(`${rest}/api`);
  assert.deepEqual([root.dspaceServer, root.dspaceUI, root.dspaceVersion], [rest, web, 'UniLib 1.0']);

  // Giảng viên tìm: tới khi worker đưa vào chỉ mục.
  const find = async (query) => (await json(`${rest}/api/discover/search/objects?${query}`))._embedded.searchResult._embedded.objects.map((o) => o._embedded.indexableObject);
  let found;
  for (let i = 0; !(found = (await find('query=sach+mo&dsoType=ITEM&page=0&size=10&f.has_content_in_original_bundle=true%2Cequals')).find(({ uuid }) => uuid === open.instanceId)); i++) {
    assert.ok(i < 60, 'LMS không tìm thấy tài liệu vừa nạp');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(found.name, 'Sách mở');
  assert.ok((await find('dsoType=ITEM&page=0&size=10')).some(({ uuid }) => uuid === read.instanceId));

  /** Từng tệp: tên, địa chỉ, ai cũng tải được không. */
  const inspect = async ({ instanceId }) => {
    const item = await json(`${rest}/api/core/items/${instanceId}?embed=bundles/bitstreams`);
    const [file] = item._embedded.bundles._embedded.bundles.find(({ name }) => name === 'ORIGINAL')._embedded.bitstreams._embedded.bitstreams;
    const uri = file._links.self.href;
    const { page } = await json(`${rest}/api/authz/authorizations/search/object?uri=${encodeURIComponent(uri)}&feature=canDownload`);
    // Cách dự phòng của LMS phải cho cùng câu trả lời.
    const probe = await call(`${rest}/api/core/bitstreams/${file.uuid}/content`, { headers: { range: 'bytes=0-0' } });
    assert.equal(probe.status, page.totalElements ? 206 : 401);
    return { ...file, item, free: page.totalElements === 1 };
  };
  const [free, limited, later] = [await inspect(open), await inspect(read), await inspect(embargo)];
  assert.deepEqual([free.free, limited.free, later.free], [true, false, false]);
  assert.equal(free.uuid, open.taiLieuSo);
  assert.equal(free.name, 'Sách mở - Toàn văn.pdf');
  const whole = await call(`${rest}/api/core/bitstreams/${free.uuid}/content`);
  // Tệp phát là bản đọc đã qua bộ xử lý cách ly (docs/13), không phải bản gốc: so với bản đọc trong kho.
  assert.ok(whole.status === 200 && createHash('sha256').update(whole.body).digest('hex') === open.sha256 && whole.body.length === free.sizeBytes);
  assert.ok(whole.body.subarray(0, 5).equals(pdf.subarray(0, 5))); // vẫn là PDF
  assert.equal((await call(`${rest.replace(A, B)}/api/core/bitstreams/${free.uuid}/content`)).status, 404);
  console.log('LMS: tìm, đọc danh sách tệp, hỏi quyền; tệp mở tải đủ, tệp hạn chế 401, trường khác 404');

  // Liên kết cố định
  const { handle } = free.item;
  assert.match(handle, /^20\.500\.99999\/\d+$/);
  for (const path of [`/handle/${handle}`, `/items/${open.instanceId}`]) {
    const { status, headers } = await call(web + path);
    assert.equal(status, 301, path);
    const target = new URL(headers.location, web);
    assert.ok(target.pathname.startsWith(`/vi/tai-lieu/${open.instanceId}`), headers.location);
  }
  for (const path of ['/handle/20.500.99999/99999999', '/items/khong-phai-ma', `/bitstreams/${open.instanceId}/download`, '/bitstreams/x/download'])
    assert.equal((await call(web + path)).status, 404, path);
  assert.equal((await call(`http://${B}:${port}/handle/${handle}`)).status, 404);

  // Sinh viên bấm trong bài học
  const student = await visitor(null);
  const [got] = await Promise.all([student.waitForEvent('download'), student.goto(`${web}/bitstreams/${free.uuid}/download`).catch(() => {})]);
  assert.equal(got.suggestedFilename(), 'Sách mở - Toàn văn.pdf');
  idp.user = signIn('SV-1');
  await student.goto(`${web}/bitstreams/${limited.uuid}/download`);
  await student.waitForURL(`**/vi/doc/${limited.uuid}`);
  await student.locator('.page[data-page-number] .textLayer span').first().waitFor({ timeout: 20_000 });
  await student.goto(`${web}/bitstreams/${later.uuid}/download`);
  await student.getByRole('heading', { name: 'Tài liệu này sẽ mở từ ngày 01/09/2099' }).waitFor();
  console.log('Sinh viên bấm từ LMS: tệp mở tải ngay; tệp hạn chế đăng nhập xong vào thẳng trình đọc');

  // Bên thu thập đọc OAI-PMH, rồi mở định danh đầu tiên
  const records = String((await call(`${rest}/oai/request?verb=ListRecords&metadataPrefix=oai_dc`)).body);
  assert.ok(!records.includes('<error') && records.includes('Sách mở') && !records.includes('của trường 2'));
  assert.equal(await student.evaluate((text) => new DOMParser().parseFromString(text, 'text/xml').querySelector('parsererror')?.textContent ?? null, records), null);
  assert.deepEqual(student.errors, []);
  await student.context().close();
  const first = /<dc:identifier>([^<]+)/.exec(records)[1];
  assert.ok(first.startsWith(`${web}/handle/`), first);
  assert.equal((await call(first)).status, 301);
  console.log('OAI-PMH: đọc được qua tên miền kho, định danh mở đúng trang tài liệu');
}
