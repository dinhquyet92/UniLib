// Trọn luồng bằng trình duyệt thật, qua mọi phần: thủ thư nhập sách và bản in, công bố, nạp PDF;
// bạn đọc tìm không dấu, thấy bản in, đăng nhập, đọc online; thủ thư gỡ thì bạn đọc phải dừng.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launch, makeBook, startMedia } from '../../web/test/doc-online.mjs';

const run = promisify(execFile);
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const WEB_PORT = 3998;

export async function tronLuong({ web, admin, adminPort, slug, secrets, sql, idp, staff: cataloger, borrower }) {
  writeFileSync(join(secrets, slug, 'oidc-web'), 'bi-mat-web\n');
  const { env, media } = await startMedia([slug], secrets);
  const portal = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: at('../../web'), env: { ...env, ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const browser = await launch();
  try {
    const open = async () => {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      page.setDefaultTimeout(15_000);
      return page;
    };
    const shot = async (page, name) => {
      if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`), fullPage: true });
    };

    // Thủ thư nhập bằng biểu mẫu
    const staff = await open();
    idp.user = cataloger;
    await staff.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/bien-muc/moi`);
    await staff.getByLabel('Nhan đề (bắt buộc)').fill('Địa chất đại cương');
    await staff.getByLabel('Năm xuất bản').fill('2023');
    await staff.getByRole('button', { name: 'Lưu nháp' }).click();
    await staff.waitForURL(/\/bien-muc\/[0-9a-f-]{36}$/);
    const id = staff.url().split('/').at(-1);
    await staff.getByLabel('Mã vạch, mỗi dòng một bản').fill('DC-001\nDC-002');
    await staff.getByLabel('Kệ', { exact: true }).first().fill('C1-07');
    await staff.getByRole('button', { name: 'Thêm 2 bản' }).click();
    await staff.getByRole('rowheader', { name: 'DC-002' }).or(staff.getByRole('cell', { name: 'DC-002' })).first().waitFor();
    await staff.getByRole('button', { name: /công bố/i }).click();
    await staff.getByRole('button', { name: 'Gỡ khỏi cổng' }).waitFor();
    await shot(staff, 'tron-luong-thu-thu');

    const file = join(secrets, 'dia-chat.pdf');
    writeFileSync(file, await makeBook(browser));
    const { stdout } = await run(process.execPath, [
      at('../../api/dist/ingest.js'), '--truong', slug, '--bieu-ghi', id, '--tep', file,
      '--muc', 'read_online', '--can-cu', 'author_grant', '--giay-phep', 'Bài thử',
    ], { env: { ...env, DATABASE_URL: process.env.WORKER_DATABASE_URL } });
    const { taiLieuSo } = JSON.parse(stdout);

    // Bạn đọc tìm không dấu, lọc "đọc được ngay"
    const reader = await open();
    const results = `http://${web}:${WEB_PORT}/vi/tim-kiem?q=dia+chat+dai+cuong&ready=1`;
    const hit = reader.getByRole('link', { name: 'Địa chất đại cương' });
    for (let i = 0; ; i++) {
      const loaded = await reader.goto(results).catch(() => null); // cổng có thể chưa khởi động xong
      if (loaded?.ok() && (await hit.count())) break;
      assert.ok(i < 60, 'công bố và nạp tệp rồi mà bạn đọc không tìm thấy');
      await reader.waitForTimeout(500);
    }
    await reader.getByText('Còn 2 bản trên kệ').waitFor();
    await hit.click();
    await reader.getByText('DC-001').waitFor();
    await shot(reader, 'tron-luong-tai-lieu');
    idp.user = borrower;
    await reader.getByRole('link', { name: 'Đăng nhập để đọc' }).click();
    await reader.waitForURL(`**/vi/doc/${taiLieuSo}`);
    await reader.locator('.page .textLayer span').first().waitFor();
    assert.equal(await reader.locator('.page').count(), 12);
    await shot(reader, 'tron-luong-doc');

    // Thủ thư gỡ khi bạn đọc đang mở
    staff.once('dialog', (dialog) => dialog.accept());
    await staff.getByRole('button', { name: 'Gỡ khỏi cổng' }).click();
    await staff.getByRole('button', { name: /công bố/i }).waitFor();
    await reader.locator('.reader-pages').focus();
    await reader.keyboard.press('End');
    await reader.getByRole('heading', { name: 'Bản đọc online này đã được gỡ' }).waitFor();
    assert.equal(await reader.locator('.page').count(), 0);
    await reader.goto(results);
    assert.equal(await hit.count(), 0);
    assert.equal(sql(`SELECT count(DISTINCT resource) FROM platform.audit_log WHERE resource LIKE '%${id}%'`).trim() > 0, true);
    console.log('Trọn luồng: thủ thư nhập, công bố, nạp PDF; bạn đọc tìm thấy và đọc; gỡ thì dừng ngay');
  } finally {
    await browser.close();
    portal.kill();
    media.kill();
  }
}
