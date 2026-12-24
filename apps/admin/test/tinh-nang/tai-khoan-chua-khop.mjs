// Tài khoản chưa khớp mã bằng trình duyệt thật (docs/18, mục 18.3): hai người đăng nhập cổng bạn đọc nhưng không nối được
// hồ sơ; thủ thư quản lý tài khoản bạn đọc tra đúng mã rồi nối, chuyển hồ sơ sang tài khoản mới, xem lại các việc đã làm.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function taiKhoanChuaKhop({ open, shot, web, webPort, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const oldSub = randomUUID();
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name, idp_subject) VALUES
         (${tenant}, 'TT-TK', 'Phạm Quản Lý Tài Khoản', NULL), (${tenant}, 'SV-TK1', 'Đỗ Văn Đúng', NULL),
         (${tenant}, 'SV-TK2', 'Vũ Thị Đổi', '${oldSub}')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'patron_records' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TT-TK'`);
  const signIn = async (page, base, user, path) => {
    idp.user = user;
    await page.goto(`${base}/api/auth/login?ve=${encodeURIComponent(path)}`);
  };
  const portal = `http://${web}:${webPort}`;

  // Hai người đăng nhập cổng bạn đọc: một người mã bị gõ sai, một người được cấp tài khoản mới.
  const typo = { sub: randomUUID(), code: 'SV-TKI', email: 'dung@sv.example' };
  const fresh = { sub: randomUUID(), code: 'SV-TK2' };
  for (const user of [typo, fresh]) {
    const page = await open();
    await signIn(page, portal, user, '/tai-khoan');
    await page.waitForURL(`${portal}/tai-khoan`);
    await page.context().close();
  }
  assert.equal(sql(`SELECT count(*) FROM iam.account_mismatch WHERE tenant_id = ${tenant} AND resolved_at IS NULL`).trim(), '2');

  const staff = await open();
  await signIn(staff, `http://${admin}:${adminPort}`, { sub: randomUUID(), code: 'TT-TK', amr: ['totp'] }, '/');
  await staff.waitForURL(/\/tai-khoan-chua-khop$/);
  await staff.getByRole('link', { name: 'Đang chờ (2)' }).waitFor();
  assert.equal(await staff.getByRole('link', { name: 'Biểu ghi' }).count(), 0); // không có vai trò biên mục
  await shot(staff, 'tai-khoan-chua-khop');

  // Mã gõ sai: tra đúng mã rồi nối
  const wrong = staff.getByRole('listitem').filter({ hasText: 'SV-TKI' });
  await wrong.getByText('Không có hồ sơ nào mang mã này').waitFor();
  await wrong.getByText('Nối với hồ sơ đúng').click();
  await wrong.getByLabel('Mã sinh viên hoặc cán bộ của hồ sơ đúng').fill('SV-TK');
  await wrong.getByRole('button', { name: 'Tra' }).click();
  await wrong.getByText('Không có hồ sơ nào mang mã SV-TK.').waitFor(); // không tìm gần đúng
  await wrong.getByLabel('Mã sinh viên hoặc cán bộ của hồ sơ đúng').fill('SV-TK1');
  await wrong.getByRole('button', { name: 'Tra' }).click();
  await wrong.getByText('Đỗ Văn Đúng').waitFor();
  await shot(staff, 'tai-khoan-chua-khop-tra-ma');
  await wrong.getByRole('button', { name: 'Nối với hồ sơ này' }).click();
  await staff.getByText('Đã nối tài khoản với hồ sơ Đỗ Văn Đúng.', { exact: false }).waitFor();
  assert.equal(sql(`SELECT idp_subject FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'SV-TK1'`).trim(), typo.sub);

  // Tài khoản mới: phải xác nhận đã đối chiếu giấy tờ
  const moved = staff.getByRole('listitem').filter({ hasText: 'SV-TK2' });
  await moved.getByText('Mã này đã thuộc hồ sơ Vũ Thị Đổi', { exact: false }).waitFor();
  await moved.getByText('Chuyển hồ sơ sang tài khoản mới').click();
  const button = moved.getByRole('button', { name: 'Chuyển sang tài khoản mới' });
  assert.equal(await button.isDisabled(), true);
  await moved.getByRole('checkbox').check();
  await button.click();
  await staff.getByText('Đã chuyển hồ sơ Vũ Thị Đổi sang tài khoản mới.', { exact: false }).waitFor();
  assert.equal(sql(`SELECT idp_subject FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'SV-TK2'`).trim(), fresh.sub);
  await staff.getByText('Không có tài khoản nào đang chờ.', { exact: false }).waitFor();

  await staff.getByRole('link', { name: 'Đã xử lý' }).click();
  await staff.getByText('Đã chuyển hồ sơ sang tài khoản này').waitFor();
  await staff.getByText('Đã nối với hồ sơ', { exact: true }).waitFor();
  await staff.getByText(/Phạm Quản Lý Tài Khoản, \d/).first().waitFor();
  await shot(staff, 'tai-khoan-chua-khop-da-xu-ly');

  // Người vừa được nối đăng nhập lại là thành viên
  const reader = await open();
  await signIn(reader, portal, typo, '/tai-khoan');
  await reader.getByText('Đỗ Văn Đúng').first().waitFor();
  await reader.context().close();

  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.reload();
  assert.ok(await staff.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await staff.context().close();
  console.log('Tài khoản chưa khớp: thủ thư tra đúng mã rồi nối, chuyển hồ sơ sang tài khoản mới có xác nhận, người được nối vào được ngay');
}
