// Đọc online bằng trình duyệt thật với bản build của mọi phần: nạp tệp bằng lệnh, quét virus, cất vào
// SeaweedFS, đọc qua media-gateway, mượn số, gỡ khi đang đọc. Do thu-cong-web.mjs gọi.
// CHROMIUM_PATH: trình duyệt cần dùng (mặc định Chrome đã cài). SHOTS_DIR: nơi ghi ảnh chụp, nếu muốn xem.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, devices } from 'playwright-core';
import { lms, startRepo } from './lms.mjs';
import { provisionTenant } from '../../../packages/storage/dist/index.js';

const run = promisify(execFile);
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const S3_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const MEDIA_PORT = process.env.MEDIA_PORT;

/** Tạo kho tệp cho các trường rồi chạy media-gateway. */
export async function startMedia(slugs, secrets) {
  const admin = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
  await Promise.all(slugs.map((slug) => provisionTenant(slug, { endpoint: S3_ENDPOINT, admin, secretsDir: secrets, retentionDays: 1 })));
  const env = { ...process.env, S3_ENDPOINT, SECRETS_DIR: secrets };
  const media = spawn(process.execPath, [at('../../media-gateway/dist/main.js')], {
    env: { ...env, PORT: MEDIA_PORT, ALLOW_HTTP: '1' }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  return { env, media };
}

/** `args`: tham số thêm cho Chrome, khi bài thử cần. */
export const launch = (...args) =>
  chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chrome' }),
    env: { ...process.env, LC_ALL: 'C.UTF-8' }, // thiếu thì Chrome không đặt được tên tệp tiếng Việt
    args: ['--no-proxy-server', '--host-resolver-rules=MAP *.example 127.0.0.1', ...args],
  });

export async function docOnline({ hosts: [A, B], slugs, secrets, sql, idp, port, signIn }) {
  const { env, media } = await startMedia(slugs, secrets);
  const repo = await startRepo();
  const browser = await launch();
  const shot = async (page, name) => {
    if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`) });
  };
  try {
    const file = join(secrets, 'thu.pdf');
    const pdf = await makeBook(browser);
    writeFileSync(file, pdf);
    const url = (host, path) => `http://${host}:${port}${path}`;
    const instance = (slug, title) => sql(
      `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
       SELECT id, 'textbook', '${title}', 'public', now() FROM tenancy.tenant WHERE slug = '${slug}' RETURNING id`).trim().split('\n')[0];
    const ingest = async (slug, title, ...policy) => {
      const instanceId = instance(slug, title);
      const { stdout } = await run(process.execPath, [
        at('../../api/dist/ingest.js'), '--truong', slug, '--bieu-ghi', instanceId, '--tep', file,
        '--can-cu', 'author_grant', '--giay-phep', 'Bài thử', ...policy,
      ], { env: { ...env, DATABASE_URL: process.env.WORKER_DATABASE_URL } });
      return { instanceId, ...JSON.parse(stdout) };
    };
    const [open, read, loan, embargo, take] = await Promise.all([
      ingest(slugs[0], 'Sách mở', '--muc', 'open'),
      ingest(slugs[0], 'Giáo trình đọc online', '--muc', 'read_online'),
      ingest(slugs[0], 'Sách một người đọc', '--muc', 'controlled_loan', '--so-nguoi', '1'),
      ingest(slugs[0], 'Luận văn chưa mở', '--muc', 'open', '--embargo', '2099-09-01'),
      ingest(slugs[0], 'Bài giảng tải được', '--muc', 'authenticated', '--tai-ve'),
    ]);
    assert.equal(open.soTrang, 12);
    await assert.rejects(ingest(slugs[1], 'Thiếu số người', '--muc', 'controlled_loan'), /--so-nguoi: Hãy nhập số người/);
    console.log('Nạp tệp bằng lệnh: 5 tài liệu đã quét virus và cất vào kho');

    /** Một người với trình duyệt riêng. */
    const visitor = async (code, device = {}, host = A) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...device });
      const page = await context.newPage();
      page.seen = [];
      page.errors = [];
      page.on('request', (request) => page.seen.push(request.url()));
      page.on('pageerror', (error) => page.errors.push(error.message));
      page.ranges = new Set(); // các dải tệp đang tải dở
      page.on('request', (request) => request.url().endsWith('/v1/content') && page.ranges.add(request));
      for (const over of ['requestfinished', 'requestfailed']) page.on(over, (request) => page.ranges.delete(request));
      if (code) {
        idp.user = signIn(code);
        await page.goto(url(host, '/api/auth/login?ve=/tai-khoan'));
        await page.getByRole('main').waitFor();
      }
      return page;
    };
    const ready = (page) => page.locator('.page[data-page-number] .textLayer span').first().waitFor({ timeout: 20_000 });
    const onPage = (page, n) => page.waitForFunction((n) => document.querySelector('.reader-page input')?.value === String(n), n);
    /** Chờ tới khi trình đọc thôi xin dải: liền một giây không còn dải nào đang tải. */
    const idle = async (page) => {
      for (let quiet = 0, i = 0; quiet < 10; quiet = page.ranges.size ? 0 : quiet + 1, i++) {
        assert.ok(i < 300, 'trình đọc xin dải mãi không dừng');
        await page.waitForTimeout(100);
      }
    };
    const press = async (page, key) => {
      await page.locator('.reader-pages').focus();
      await page.keyboard.press(key);
    };

    // Khách chưa đăng nhập
    const guest = await visitor(null);
    await guest.goto(url(A, `/vi/tai-lieu/${open.instanceId}`));
    await shot(guest, 'tai-lieu-khach');
    await guest.getByRole('link', { name: /^Đọc online/ }).click();
    await ready(guest);
    assert.equal(await guest.locator('.page').count(), 12);
    assert.ok(!guest.seen.some((address) => address.includes(':8333')), 'trình duyệt không được thấy kho tệp');
    assert.ok(guest.seen.every((address) => [port, Number(MEDIA_PORT)].includes(Number(new URL(address).port)) || !address.startsWith('http')), 'không được tải gì từ ngoài');
    await guest.goto(url(A, `/vi/tai-lieu/${read.instanceId}`));
    assert.equal(await guest.getByRole('link', { name: 'Đăng nhập để đọc' }).getAttribute('href'), `/api/auth/login?ve=${encodeURIComponent(`/vi/doc/${read.taiLieuSo}`)}`);
    await guest.goto(url(A, `/vi/doc/${read.taiLieuSo}`));
    await guest.getByRole('heading', { name: 'Bạn cần đăng nhập để đọc' }).waitFor();
    await guest.goto(url(A, `/vi/tai-lieu/${embargo.instanceId}`));
    await guest.getByText('Mở từ ngày 01/09/2099').waitFor();
    await guest.goto(url(A, `/vi/doc/${embargo.taiLieuSo}`));
    await guest.getByRole('heading', { name: 'Tài liệu này sẽ mở từ ngày 01/09/2099' }).waitFor();
    await shot(guest, 'chua-mo');
    assert.equal((await guest.goto(url(B, `/vi/doc/${open.taiLieuSo}`))).status(), 404);
    console.log('Khách: đọc được sách mở; tài liệu khác nói rõ lý do; mở chéo trường: 404');

    // Tài liệu ở đây chèn thẳng vào CSDL nên chưa có handle; công bố qua ứng dụng thủ thư thì có ngay.
    sql(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value)
         SELECT tenant_id, id, 'handle', '20.500.99999/900001' FROM catalog.instance WHERE id = '${open.instanceId}'`);
    await lms({ hosts: [A, B], port, pdf, open, read, embargo, visitor, idp, signIn });

    // Bạn đọc trên máy tính: phím, tìm, mục lục, phóng to
    const desk = await visitor('SV-1');
    await desk.goto(url(A, `/vi/doc/${read.taiLieuSo}`));
    await ready(desk);
    const mark = decodeURIComponent(await desk.locator('.page').first().evaluate((page) => getComputedStyle(page, '::before').backgroundImage));
    assert.match(mark, /BD-[0-9A-F]{8} · \d/);
    assert.ok(!mark.includes('Bạn đọc trường'));
    // So điểm ảnh: dấu mờ phải thật sự hiện trên trang, không chỉ có trong CSS.
    const look = async () => (await desk.locator('.reader-pages').screenshot()).toString('base64');
    const marked = await look();
    const hide = await desk.addStyleTag({ content: '.reader { --watermark: none !important; }' });
    assert.notEqual(await look(), marked);
    await hide.evaluate((node) => node.remove());
    assert.equal(await look(), marked);
    assert.equal(await desk.getByRole('button', { name: 'Tải về' }).count(), 0);
    await press(desk, 'ArrowRight');
    await onPage(desk, 2);
    await press(desk, 'End');
    await onPage(desk, 12);
    await press(desk, 'Home');
    await onPage(desk, 1);
    const width = () => desk.locator('.page').first().evaluate((page) => page.clientWidth);
    const before = await width();
    await press(desk, '+');
    assert.ok((await width()) > before);
    await press(desk, '0');
    assert.equal(await width(), before);
    await desk.keyboard.press('Control+f');
    await desk.getByRole('searchbox').fill('thu vien so');
    await desk.locator('.reader-find [role=status]', { hasText: /^\d+\/12$/ }).waitFor();
    await shot(desk, 'may-tinh-tim');
    await desk.getByRole('searchbox').fill('khongcochunay');
    await desk.locator('.reader-find [role=status]', { hasText: 'Không thấy' }).waitFor();
    await desk.keyboard.press('Escape');
    await desk.getByRole('button', { name: 'Mục lục' }).click();
    await desk.getByRole('button', { name: 'Chương 7. Kho tài liệu' }).click();
    await onPage(desk, 7);
    await shot(desk, 'may-tinh-muc-luc');
    // Bấm mục lục rồi gõ số trang ngay, khi trang kia chưa vẽ xong: con trỏ và số đang gõ phải còn nguyên.
    await desk.evaluate(() => {
      [...document.querySelectorAll('.reader-contents button')].find((button) => button.textContent.includes('Chương 10.')).click();
      const box = document.querySelector('.reader-page input');
      box.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, '9');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await desk.locator('.page[data-page-number="10"] .textLayer span').first().waitFor();
    await desk.waitForTimeout(100);
    assert.deepEqual(await desk.evaluate(() => [document.activeElement.ariaLabel, document.activeElement.value]), ['Số trang', '9']);
    await desk.getByLabel('Số trang').press('Enter');
    // Chờ đúng trang 9: lần lưu của trang 7 ngay trước đó có thể tới trễ.
    for (let i = 0; !sql(`SELECT 1 FROM engagement.reading_position WHERE digital_object_id = '${read.taiLieuSo}' AND page = 9`).trim(); i++) {
      assert.ok(i < 40, 'không lưu được trang đang đọc');
      await desk.waitForTimeout(250);
    }
    console.log('Máy tính: phím, phóng to, tìm không dấu, mục lục; watermark chỉ có mã rút gọn');

    // Cùng người đó trên điện thoại
    const phone = await visitor('SV-1', devices['Pixel 7']);
    await phone.clock.install();
    await phone.goto(url(A, `/vi/tai-lieu/${read.instanceId}`));
    await shot(phone, 'dien-thoai-tai-lieu');
    await phone.getByRole('link', { name: /^Đọc online/ }).tap();
    await onPage(phone, 9);
    await phone.locator('.page[data-page-number="9"] .textLayer span').first().waitFor();
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'không được tràn ngang');
    const small = await phone.locator('.reader button, .reader a.tool').evaluateAll((all) =>
      all.filter((node) => node.offsetWidth && (node.offsetWidth < 44 || node.offsetHeight < 44)).map((node) => node.ariaLabel));
    assert.deepEqual(small, []);
    await shot(phone, 'dien-thoai-doc');
    await phone.getByRole('button', { name: 'Mục lục' }).tap();
    await shot(phone, 'dien-thoai-muc-luc');
    await phone.getByRole('button', { name: 'Chương 3. Mượn trả' }).tap();
    await onPage(phone, 3);
    console.log('Điện thoại: mở tiếp đúng trang đang đọc ở máy tính');

    // Gỡ khi đang đọc: máy tính xin dải mới thì dừng ngay; điện thoại để yên thì dừng ở lần gia hạn vé.
    await desk.goto(url(A, `/vi/tai-lieu/${read.instanceId}`));
    await desk.getByRole('link', { name: /^Đọc online/ }).click();
    await onPage(desk, 9);
    await ready(desk);
    // Trang 9 hiện rồi trình đọc vẫn còn tải tiếp các trang kề. Dải nào tới sau lúc gỡ thì bị từ chối và trình đọc dừng
    // ngay (đúng), nhưng khi đó không còn vùng đọc để bấm Home. Nên chờ tải xong cả hai máy rồi mới gỡ.
    await Promise.all([idle(desk), idle(phone)]);
    sql(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = '${read.instanceId}'`);
    await press(desk, 'Home');
    const gone = { name: 'Bản đọc online này đã được gỡ' };
    await desk.getByRole('heading', gone).waitFor({ timeout: 10_000 });
    assert.equal(await phone.getByRole('heading', gone).count(), 0);
    await phone.clock.fastForward(5 * 60_000);
    await phone.getByRole('heading', gone).waitFor({ timeout: 10_000 });
    assert.equal(await phone.locator('.page').count(), 0);
    assert.equal(await desk.locator('.page').count(), 0);
    await shot(desk, 'da-go');
    console.log('Gỡ khi đang đọc: trình đọc dừng, xoá nội dung và nói lý do');

    // Mượn số: một chỗ, hai người
    await desk.goto(url(A, `/vi/doc/${loan.taiLieuSo}`));
    await ready(desk);
    const other = await visitor('SV-2');
    await other.goto(url(A, `/vi/tai-lieu/${loan.instanceId}`));
    await other.getByText('Đang có 1/1 người đọc').first().waitFor();
    await other.goto(url(A, `/vi/doc/${loan.taiLieuSo}`));
    await other.getByRole('heading', { name: 'Đã đủ người đọc cùng lúc' }).waitFor();
    await shot(other, 'het-cho');
    await desk.getByRole('link', { name: 'Về trang tài liệu' }).click();
    await desk.getByRole('heading', { name: 'Các cách đọc' }).waitFor();
    await desk.waitForTimeout(500); // tín hiệu đóng đi sau khi trang mới đã bắt đầu tải
    await desk.reload();
    await desk.getByText('Đang có 0/1 người đọc').waitFor({ timeout: 5_000 });
    await other.getByRole('button', { name: 'Thử lại' }).click();
    await ready(other);
    console.log('Mượn số: người thứ hai phải chờ; người đầu đóng là có chỗ ngay');

    // Tải về
    await desk.goto(url(A, `/vi/doc/${take.taiLieuSo}`));
    await ready(desk);
    const [got] = await Promise.all([desk.waitForEvent('download'), desk.getByRole('button', { name: 'Tải về' }).click()]);
    assert.equal(got.suggestedFilename(), 'Bài giảng tải được - Toàn văn.pdf');
    await press(desk, 'End'); // vé đã đổi khi tải về, đọc tiếp vẫn được
    await onPage(desk, 12);
    console.log('Tải về: chỉ có ở tài liệu cho phép, đúng tên tệp');

    for (const page of [guest, desk, phone, other]) assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
    media.kill();
    repo.close();
  }
}

/** Sách tự sinh 12 trang tiếng Việt, có mục lục và ảnh nhiễu để tệp đủ lớn cho việc đọc theo dải. */
export async function makeBook(browser) {
  const names = ['Mở đầu', 'Bạn đọc', 'Mượn trả', 'Phòng đọc', 'Tra cứu', 'Biên mục', 'Kho tài liệu', 'Bản quyền', 'Học liệu', 'Luận văn', 'Thống kê', 'Kết luận'];
  const page = await browser.newPage();
  await page.setContent(`<html lang="vi"><style>section{break-after:page}section:last-child{break-after:auto}body{font:15px/1.7 sans-serif}canvas{display:block;margin-top:24px}</style>${names
    .map((name, i) => `<section><h1>Chương ${i + 1}. ${name}</h1><p>Thư viện số phục vụ bạn đọc ở mọi nơi. Đây là nội dung tự sinh để thử trình đọc, trang ${i + 1}.</p>
      <p>${'Mỗi chương nói về một phần việc của thư viện và cách bạn đọc sử dụng phần đó trong học tập, nghiên cứu. '.repeat(6)}</p><canvas width="500" height="260"></canvas></section>`)
    .join('')}</html>`);
  await page.evaluate(() => {
    for (const canvas of document.querySelectorAll('canvas')) {
      const context = canvas.getContext('2d');
      const image = context.createImageData(canvas.width, canvas.height);
      for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : 120 + Math.random() * 130;
      context.putImageData(image, 0, 0);
    }
  });
  const pdf = await page.pdf({ format: 'A5', margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' }, outline: true, tagged: true });
  await page.close();
  return pdf;
}
