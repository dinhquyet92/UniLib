// Thông báo qua email (docs/dac-ta/notification.md) bằng trình duyệt thật: quản trị trường bật tính năng, người phụ trách
// sửa mẫu thư rồi dùng lại mẫu gốc, bạn đọc chọn cách nhận. Gửi thư thật qua SMTP có bài thử riêng ở apps/api.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function thongBao({ open, shot, admin, adminPort, web, webPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name, email) VALUES
         (${tenant}, 'TB-QT', 'Đỗ Quản Trị Thư', NULL), (${tenant}, 'TB-1', 'Mai Phụ Trách Thư', NULL), (${tenant}, 'TB-2', 'Vũ Bạn Đọc Thư', 'ban.doc@truong.example')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, CASE external_id WHEN 'TB-QT' THEN 'tenant_admin' ELSE 'notification_admin' END
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('TB-QT', 'TB-1')`);
  const enter = async (code, address) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(address);
    return page;
  };
  const noSideScroll = async (page) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  };

  // Chưa bật: bạn đọc không thấy gì
  const reader = await enter('TB-2', `http://${web}:${webPort}/api/auth/login?ve=/tai-khoan`);
  await reader.getByRole('heading', { name: 'Tài khoản của bạn' }).waitFor();
  assert.equal(await reader.getByRole('heading', { name: 'Thông báo qua email' }).count(), 0);

  const keeper = await enter('TB-1', `http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await keeper.waitForURL(/\/thong-bao$/);
  await keeper.getByText('Đang tắt, bạn đọc chưa nhận được thư nào.', { exact: false }).waitFor();
  await keeper.getByText('Chưa có máy chủ thư.', { exact: false }).waitFor();
  assert.equal(await keeper.getByRole('link', { name: 'Tính năng' }).count(), 0); // không phải quản trị trường

  const boss = await enter('TB-QT', `http://${admin}:${adminPort}/api/auth/login?ve=/cau-hinh/tinh-nang`);
  await boss.getByRole('button', { name: 'Bật Thông báo qua email' }).click();
  await boss.getByText('Đã bật “Thông báo qua email”.').waitFor();
  assert.equal(await boss.getByRole('link', { name: 'Thông báo', exact: true }).count(), 0); // quản trị không tự có quyền thông báo
  await shot(boss, 'tinh-nang');
  assert.equal(sql(`SELECT count(*) FROM platform.audit_log WHERE tenant_id = ${tenant} AND action = 'platform.feature.updated'`).trim(), '1');

  // Sửa mẫu thư: sai chỗ điền thì chỉ đúng ô, lưu xong bản xem thử đổi theo
  await keeper.reload();
  assert.equal(await keeper.getByText('Đang tắt, bạn đọc chưa nhận được thư nào.', { exact: false }).count(), 0);
  await shot(keeper, 'thong-bao');
  await keeper.getByRole('link', { name: 'Sách sắp đến hạn trả' }).click();
  const form = keeper.getByRole('form', { name: 'Tiếng Việt' });
  const subject = form.getByLabel('Tiêu đề');
  const original = await subject.inputValue();
  await subject.fill('Nhắc hạn {{ten_sach}}');
  await form.getByRole('button', { name: 'Lưu' }).click();
  await form.getByText('Chỗ điền không đúng: {{ten_sach}}', { exact: false }).waitFor();
  await subject.fill('Nhắc hạn trả {{so_cuon}} cuốn');
  await form.getByRole('button', { name: 'Lưu' }).click();
  await form.getByText('Đã lưu. Thư gửi từ giờ dùng mẫu này.').waitFor();
  await form.getByText('Xem thử bản đã lưu').click();
  await form.getByText('Nhắc hạn trả 2 cuốn').waitFor();
  await shot(keeper, 'thong-bao-mau');
  await noSideScroll(keeper);
  keeper.once('dialog', (dialog) => dialog.accept());
  await form.getByRole('button', { name: 'Dùng lại mẫu gốc' }).click();
  await form.getByText('Đã dùng lại mẫu gốc.').waitFor();
  await form.getByRole('button', { name: 'Dùng lại mẫu gốc' }).waitFor({ state: 'detached' });
  assert.equal(await subject.inputValue(), original);
  console.log('Thông báo: quản trị trường bật tính năng; người phụ trách sửa mẫu, sai chỗ điền thì chỉ đúng ô, dùng lại mẫu gốc');

  // Bạn đọc chọn cách nhận
  const mine = () => sql(`SELECT concat_ws('|', f.email, f.lang, to_char(f.quiet_from, 'HH24:MI'), to_char(f.quiet_to, 'HH24:MI')) FROM notification.preference f
                            JOIN iam.person p ON p.id = f.person_id WHERE p.tenant_id = ${tenant} AND p.external_id = 'TB-2'`).trim();
  await reader.reload();
  await reader.getByText('gửi tới ban.doc@truong.example', { exact: false }).waitFor();
  const save = reader.getByRole('button', { name: 'Lưu cách nhận thông báo' });
  await reader.getByLabel('Đến').fill('21:00'); // trùng giờ bắt đầu
  await save.click();
  await reader.getByText('Chưa lưu được: hãy nhập giờ bắt đầu và giờ kết thúc khác nhau', { exact: false }).waitFor();
  assert.equal(mine(), '');
  await reader.getByLabel('Đến').fill('06:30');
  await reader.getByLabel('Ngôn ngữ của thư').selectOption('en');
  await save.click();
  await reader.getByText('Đã lưu cách nhận thông báo.').waitFor();
  assert.equal(mine(), 't|en|21:00|06:30');
  assert.equal(await reader.getByLabel('Đến').inputValue(), '06:30');
  await shot(reader, 'thong-bao-ban-doc');
  await reader.getByLabel('Nhận email từ thư viện').uncheck();
  await reader.getByLabel('Không gửi trong giờ yên lặng').uncheck();
  await save.click();
  await reader.getByLabel('Nhận email từ thư viện').and(reader.locator(':not(:checked)')).waitFor();
  assert.equal(mine(), 'f|en');
  await noSideScroll(reader);
  await shot(reader, 'thong-bao-ban-doc-dien-thoai');

  // Tắt lại, kẻo các bài thử sau sinh thông báo chờ
  await boss.getByRole('button', { name: 'Tắt Thông báo qua email' }).click();
  await boss.getByText('Đã tắt “Thông báo qua email”.').waitFor();
  await reader.reload();
  await reader.getByRole('heading', { name: 'Tài khoản của bạn' }).waitFor();
  assert.equal(await reader.getByRole('heading', { name: 'Thông báo qua email' }).count(), 0);
  for (const page of [reader, keeper, boss]) await page.context().close();
  console.log('Thông báo: bạn đọc bật tắt email, đổi ngôn ngữ và giờ yên lặng; tắt tính năng thì phần này biến mất');
}
