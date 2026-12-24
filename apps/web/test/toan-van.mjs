// OCR và tìm trong toàn văn bằng trình duyệt thật (docs/16): nạp bản quét bằng lệnh, bộ xử lý cách ly
// nhận dạng chữ, worker đưa vào chỉ mục trang, bạn đọc tìm thấy chữ chỉ có trong nội dung và mở đúng trang.
// Do thu-cong-web.mjs gọi. Cần ảnh bộ xử lý (FILE_PROCESSOR_IMAGE, mặc định unilib/file-processor:dev).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launch, startMedia } from './doc-online.mjs';

const run = promisify(execFile);
const at = (path) => fileURLToPath(new URL(path, import.meta.url));

/** media-gateway của doc-online.mjs vừa tắt: chờ nó nhả cổng. */
async function portFree(port) {
  for (let tries = 0; tries < 50; tries++) {
    const busy = await new Promise((resolve) => {
      const socket = connect(Number(port), '127.0.0.1', () => (socket.destroy(), resolve(true))).on('error', () => resolve(false));
    });
    if (!busy) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

export async function toanVan({ hosts: [A, B], slugs, secrets, sql, idp, port, signIn }) {
  await portFree(process.env.MEDIA_PORT);
  const { env, media } = await startMedia(slugs, secrets);
  const browser = await launch();
  const shot = async (page, name) => {
    if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`) });
  };
  try {
    const url = (host, path) => `http://${host}:${port}${path}`;
    const scan = at('../../api/test/fixtures/ban-quet.pdf');
    const ingest = async (title, level) => {
      const instanceId = sql(
        `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
         SELECT id, 'thesis', '${title}', 'public', now() FROM tenancy.tenant WHERE slug = '${slugs[0]}' RETURNING id`).trim().split('\n')[0];
      const { stdout } = await run(process.execPath, [
        at('../../api/dist/ingest.js'), '--truong', slugs[0], '--bieu-ghi', instanceId, '--tep', scan,
        '--can-cu', 'author_grant', '--giay-phep', 'Bài thử', '--muc', level,
      ], { env: { ...env, DATABASE_URL: process.env.WORKER_DATABASE_URL, FILE_PROCESSOR_IMAGE: process.env.FILE_PROCESSOR_IMAGE ?? 'unilib/file-processor:dev' } });
      return { instanceId, ...JSON.parse(stdout) };
    };
    const open = await ingest('Giao thức tiết kiệm năng lượng cho nút cảm biến', 'open');
    const members = await ingest('Báo cáo nội bộ về tưới tiêu', 'read_online');
    const text = sql(`SELECT string_agg(body, ' ') FROM repository.page_text t JOIN repository.file f ON f.id = t.file_id
                       WHERE f.digital_object_id = '${open.taiLieuSo}'`);
    assert.match(text, /đồng bằng sông Cửu Long/);
    assert.match(text, /tỉnh Đồng Tháp/);
    console.log('OCR: bản quét hai trang đã có chữ tiếng Việt đúng dấu');

    const visitor = async (code) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      page.errors = [];
      page.on('pageerror', (error) => page.errors.push(error.message));
      if (code) {
        idp.user = signIn(code);
        await page.goto(url(A, '/api/auth/login?ve=/tai-khoan'));
        await page.getByRole('main').waitFor();
      }
      return page;
    };
    const results = (page) => page.locator('.result-list > li');
    const hit = (page, title) => results(page).filter({ hasText: title }).locator('.in-text');

    // Worker đưa trang vào chỉ mục sau tối đa khoảng 3 giây (nghỉ 2 giây một lượt, OpenSearch làm mới mỗi giây): tìm lại tới khi thấy.
    const findIn = async (page, q, title) => {
      for (let tries = 0; ; tries++) {
        await page.goto(url(A, `/vi/tim-kiem?q=${encodeURIComponent(q)}`));
        if (await hit(page, title).count()) return;
        assert.ok(tries < 60, `chỉ mục trang chưa có “${title}” sau 60 giây`);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    };
    const guest = await visitor(null);
    await findIn(guest, 'sông Cửu Long', 'Giao thức tiết kiệm');
    const shown = hit(guest, 'Giao thức tiết kiệm');
    assert.match(await shown.innerText(), /Khớp ở trang 1/);
    assert.equal(await shown.locator('mark').first().innerText(), 'sông Cửu Long');
    assert.equal(await hit(guest, 'Báo cáo nội bộ').count(), 0, 'khách không được tìm trong nội dung tài liệu chỉ thành viên đọc');
    await shot(guest, 'toan-van-ket-qua');
    console.log('Khách: tìm thấy chữ chỉ có trong nội dung, kèm trang và đoạn trích; tài liệu nội bộ không lộ');

    // Mở từ kết quả: đúng trang, ô tìm mở sẵn, danh sách trang khớp từ máy chủ.
    await shown.getByRole('link').click();
    await guest.locator('.page[data-page-number] .textLayer span').first().waitFor({ timeout: 20_000 });
    const hits = guest.getByRole('navigation', { name: 'Kết quả trong toàn văn' });
    await hits.getByRole('button', { name: /^Trang 1/ }).waitFor();
    assert.equal(await guest.getByRole('searchbox', { name: 'Tìm trong tài liệu' }).inputValue(), 'sông Cửu Long');
    await shot(guest, 'toan-van-trinh-doc');
    // Gõ không dấu vẫn thấy, và bấm vào thì sang đúng trang.
    await guest.getByRole('searchbox', { name: 'Tìm trong tài liệu' }).fill('tinh dong thap');
    await hits.getByRole('button', { name: /^Trang 2/ }).click();
    await guest.waitForFunction(() => document.querySelector('.reader-page input')?.value === '2');
    await shot(guest, 'toan-van-trang-2');
    assert.deepEqual(guest.errors, []);
    console.log('Trình đọc: mở đúng trang khớp, tìm không dấu trong toàn văn, bấm để sang trang');

    // Bạn đọc đã đăng nhập: tìm được cả trong nội dung tài liệu chỉ thành viên đọc.
    const member = await visitor('SV-1');
    await findIn(member, 'Đồng Tháp', 'Báo cáo nội bộ');
    // Trường B không thấy gì của trường A.
    await member.goto(url(B, `/vi/tim-kiem?q=${encodeURIComponent('Đồng Tháp')}`));
    assert.equal(await results(member).count(), 0);
    console.log('Bạn đọc: tìm được trong tài liệu chỉ thành viên đọc; trường khác không thấy');
  } finally {
    await browser.close();
    media.kill();
  }
}
