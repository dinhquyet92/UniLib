// Mục "Bản đọc online" bằng trình duyệt thật, sau khi tron-luong.mjs đã đi đường thẳng: tệp xấu, đứt mạng, huỷ,
// đóng thẻ, chỉ dùng bàn phím, hai người cùng đổi quyền, màn hình điện thoại.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EICAR, makePdf } from '../../api/test/pdf.mjs';

/** Chọn mức và khai giấy phép trong biểu mẫu đang mở. */
export async function datQuyen(form, level) {
  await form.getByRole('radio', { name: level }).check();
  await form.getByLabel('Vì sao trường được cho đọc').selectOption('author_grant');
  await form.getByLabel('Tên giấy phép hoặc số hợp đồng').fill('Bài thử');
}

export async function banDocOnline({ staff, online, secrets, sql, shot }) {
  const seen = [];
  staff.on('request', (request) => seen.push(request.url()));
  const id = staff.url().split('/').at(-1);
  const add = online.locator('details', { has: staff.getByText('Thêm bản đọc online', { exact: true }) });
  const openForm = async () => {
    if (!(await add.evaluate((element) => element.open))) await add.locator('summary').click();
  };
  const upload = add.getByRole('button', { name: 'Tải lên' });
  const pick = (name, buffer) => add.getByLabel('Tệp PDF').setInputFiles({ name, mimeType: 'application/pdf', buffer });
  const uploads = () => sql(`SELECT count(*) FROM repository.upload WHERE instance_id = '${id}' AND state NOT IN ('done', 'cancelled')`).trim();
  const objects = () => sql(`SELECT count(*) FROM repository.digital_object WHERE instance_id = '${id}'`).trim();

  // Mặc định là chặt nhất, và lỗi nhập được chỉ đúng chỗ
  await openForm();
  assert.equal(await add.getByRole('radio', { name: 'Chưa cho ai đọc' }).isChecked(), true);
  await upload.click();
  await add.getByText('Hãy chọn tệp PDF').waitFor();
  assert.equal(await staff.evaluate(() => document.activeElement.id), 'tep-pdf');
  await pick('chuong-trinh.pdf', Buffer.from('MZ'));
  await add.getByText('chuong-trinh.pdf: Tệp này không phải PDF').waitFor();
  await pick('sach.pdf', makePdf());
  await add.getByRole('radio', { name: 'Mọi người, không cần đăng nhập' }).check();
  await upload.click();
  await add.getByText('Hãy chọn căn cứ bản quyền').waitFor();
  assert.equal(await staff.evaluate(() => document.activeElement.id), 'moi-can-cu');
  await add.getByLabel('Chỉ cho một số nhóm đọc').check();
  await add.getByLabel('Giảng viên').check();
  await add.getByText('Giảng viên (phải đăng nhập) đọc và tải về được').waitFor();
  await shot(staff, 'online-bieu-mau');
  assert.equal(uploads(), '0');

  // Tệp xấu: nói rõ lý do, không vào kho
  const before = objects();
  for (const [name, buffer, text] of [
    ['nhiem.pdf', makePdf({ attachment: EICAR }), /mã độc/], ['hong.pdf', Buffer.from('%PDF-1.7\n1 0 obj\nkhông phải PDF'), /hỏng/],
  ]) {
    await openForm();
    await add.getByRole('radio', { name: 'Chưa cho ai đọc' }).check();
    await pick(name, buffer);
    await upload.click();
    await online.getByText(text).first().waitFor({ timeout: 60_000 });
    if (name === 'nhiem.pdf') await shot(staff, 'online-tep-nhiem');
    await online.getByRole('button', { name: `Cất lời báo về ${name}` }).click();
    await online.getByRole('button', { name: `Cất lời báo về ${name}` }).waitFor({ state: 'detached' });
  }
  assert.equal(objects(), before);
  await staff.getByText('tải lên một tệp nhiễm virus, đã chặn').first().waitFor();
  // Có JavaScript, có đính kèm: bộ xử lý cách ly gỡ khỏi bản đọc, thủ thư được báo (docs/16).
  await openForm();
  await add.getByRole('radio', { name: 'Chưa cho ai đọc' }).check();
  await pick('script.pdf', makePdf({ javascript: true, attachment: 'xin chao' }));
  await add.getByLabel('Tên hiện cho bạn đọc').fill('Có mã chạy');
  await upload.click();
  await online.getByText('Đã quét sạch và đưa vào kho: Có mã chạy.').waitFor({ timeout: 60_000 });
  await online.getByText('Bản đọc đã gỡ mã JavaScript, tệp đính kèm. Bản gốc giữ nguyên trong kho lưu trữ.').waitFor();
  await shot(staff, 'online-da-lam-sach');
  console.log('Màn hình tải PDF: mặc định không ai đọc; tệp nhiễm, tệp hỏng bị chặn và nói rõ vì sao; JavaScript, đính kèm được gỡ khỏi bản đọc');

  // Đứt mạng giữa chừng: tự gửi lại đúng phần dở, tệp vẫn nguyên vẹn. Thả tệp bằng chuột, bản quét không có chữ.
  const big = makePdf({ pages: 3, padding: 7 * 1024 * 1024, text: false });
  const bigFile = join(secrets, 'lon.pdf');
  writeFileSync(bigFile, big);
  const parts = [];
  await staff.route('**/uploads/*/parts/*', async (route) => {
    const n = Number(route.request().url().split('/').at(-1));
    parts.push(n);
    if (parts.length === 2) return route.abort('connectionreset');
    return route.continue();
  });
  await openForm();
  await add.getByLabel('Tệp PDF').setInputFiles(bigFile);
  await add.getByLabel('Tên hiện cho bạn đọc').fill('Bản quét');
  await upload.click();
  await online.getByText('Đã quét sạch và đưa vào kho: Bản quét.').waitFor({ timeout: 90_000 });
  assert.deepEqual(parts, [1, 2, 2, 3]);
  assert.equal(sql(`SELECT count(*) FROM repository.file f JOIN repository.digital_object o ON o.id = f.digital_object_id
    WHERE o.instance_id = '${id}' AND o.label = 'Bản quét' AND f.role = 'original' AND f.byte_size = ${big.length}`).trim(), '1');
  await online.getByText('Tệp này chỉ có ảnh chụp trang').waitFor();
  await staff.unroute('**/uploads/*/parts/*');

  // Đang gửi thì huỷ được; rời trang thì trình duyệt hỏi, và lượt dở được huỷ ngay
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await staff.route('**/uploads/*/parts/2', async (route) => (await held, route.abort().catch(() => {})));
  const begin = async () => {
    await openForm();
    await add.getByLabel('Tệp PDF').setInputFiles(bigFile);
    await upload.click();
    await online.getByRole('progressbar').waitFor();
    await staff.waitForFunction(() => Number(document.querySelector('progress')?.value) >= 30);
  };
  await begin();
  await shot(staff, 'online-dang-gui');
  await online.getByRole('button', { name: 'Huỷ tải lon.pdf' }).click();
  await online.getByRole('progressbar').waitFor({ state: 'detached' });
  await assertSoon(() => uploads() === '0', 'huỷ rồi mà lượt tải vẫn còn');
  await begin();
  const asked = staff.waitForEvent('dialog');
  const leaving = staff.reload();
  const question = await asked;
  assert.equal(question.type(), 'beforeunload');
  await question.accept();
  await leaving;
  await assertSoon(() => uploads() === '0', 'rời trang mà lượt tải dở vẫn còn');
  release();
  await staff.unroute('**/uploads/*/parts/2');
  console.log('Màn hình tải PDF: đứt mạng thì tự gửi tiếp, huỷ và rời trang không để lại gì');

  // Hai người cùng đổi quyền: người lưu sau được báo, không đè lên người trước
  const other = await staff.context().newPage();
  await other.goto(staff.url());
  const change = async (page, limit) => {
    await page.getByRole('button', { name: 'Đổi quyền đọc của Toàn văn' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('radio', { name: /giới hạn số người/ }).check();
    await dialog.getByRole('textbox', { name: 'Số người đọc cùng lúc' }).fill(limit);
    return dialog;
  };
  const [first, second] = [await change(staff, '3'), await change(other, '5')];
  await shot(staff, 'online-doi-quyen');
  await first.getByRole('button', { name: 'Lưu quyền đọc' }).click();
  await online.getByText('Đã lưu quyền đọc.').waitFor();
  await second.getByRole('button', { name: 'Lưu quyền đọc' }).click();
  await second.getByText('Người khác vừa đổi quyền đọc').waitFor();
  await second.getByRole('button', { name: 'Tải lại bản mới nhất' }).click();
  await other.getByText('cùng lúc tối đa 3 người').first().waitFor();
  await other.close();
  await staff.getByText(/Ai được đọc: Thành viên trường, chỉ đọc trên trang/).first().waitFor();

  // Chỉ bàn phím: tải phiên bản mới từ hộp thoại, Esc đóng hộp thoại và trả con trỏ về nút
  const button = online.getByRole('button', { name: 'Tải phiên bản mới của Toàn văn' });
  await button.focus();
  await staff.keyboard.press('Enter');
  await staff.getByRole('dialog').waitFor();
  await staff.keyboard.press('Escape');
  // Theo thẻ chứ không theo vai trò: hộp thoại vừa ẩn thì đã hết vai trò, nhưng React chưa gỡ xong và sẽ nuốt lần Enter kế tiếp.
  await staff.locator('dialog').waitFor({ state: 'detached' });
  assert.match(await staff.evaluate(() => document.activeElement.getAttribute('aria-label') ?? ''), /Tải phiên bản mới của Toàn văn/);
  await staff.keyboard.press('Enter');
  const chooser = staff.waitForEvent('filechooser');
  // Tìm trong hộp thoại: biểu mẫu thêm tệp ở phía sau cũng có ô cùng tên, và hộp thoại có thể chưa kịp mở.
  await staff.getByRole('dialog').getByLabel('Tệp PDF').focus();
  await staff.keyboard.press('Enter');
  await (await chooser).setFiles({ name: 'ban-2.pdf', mimeType: 'application/pdf', buffer: makePdf({ pages: 7 }) });
  await staff.getByRole('dialog').getByText('Đã chọn').waitFor();
  await staff.keyboard.press('Tab');
  await staff.keyboard.press('Enter');
  await online.getByText(/^Phiên bản 2, 7 trang/).waitFor({ timeout: 60_000 });
  await online.getByText('cùng lúc tối đa 3 người').first().waitFor(); // quyền giữ nguyên
  await online.getByText('1 phiên bản cũ').waitFor();
  assert.equal(uploads(), '0');

  // Điện thoại: không tràn ngang, nút đủ lớn để bấm
  await staff.setViewportSize({ width: 360, height: 740 });
  await openForm();
  await add.getByRole('radio', { name: /giới hạn số người/ }).check();
  await add.getByLabel('Chỉ cho một số nhóm đọc').check();
  await shot(staff, 'online-dien-thoai');
  const narrow = await staff.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    small: [...document.querySelectorAll('[aria-labelledby=doc-online] :is(button, summary, label:has(input[type=checkbox], input[type=radio]))')]
      .filter((element) => element.offsetHeight > 0 && element.offsetHeight < 44).map((element) => element.textContent),
  }));
  assert.deepEqual(narrow, { overflow: 0, small: [] });
  await online.getByRole('button', { name: 'Đổi quyền đọc của Toàn văn' }).click();
  await staff.getByRole('dialog').waitFor();
  if (process.env.SHOTS_DIR) await staff.screenshot({ path: join(process.env.SHOTS_DIR, 'online-dien-thoai-hop.png') });
  assert.equal(await staff.getByRole('dialog').evaluate((element) => element.scrollWidth - element.offsetWidth), 0); // offsetWidth gồm cả thanh cuộn dọc: hộp đủ cao thì cuộn dọc, không phải tràn ngang
  await staff.keyboard.press('Escape');
  const origin = new URL(staff.url()).origin;
  assert.deepEqual(seen.filter((address) => /^http/.test(address) && !address.startsWith(origin)), [], 'trình duyệt chỉ được nói chuyện với ứng dụng thủ thư');
  console.log('Màn hình tải PDF: hai người cùng đổi quyền, chỉ bàn phím, phiên bản mới và màn hình điện thoại đều đạt');
}

async function assertSoon(check, message) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 40, message);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
