// Phân quyền và cấu hình đăng nhập bằng trình duyệt thật (docs/18, mục 18.4): quản trị trường tra đúng mã, cấp vai trò
// giới hạn một cơ sở có hạn, không tự cấp cho mình, thu hồi; xem và sửa cấu hình đăng nhập, thay đổi nguy hiểm phải xác nhận.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function quanTriTruong({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'QT-1', 'Hoàng Quản Trị'), (${tenant}, 'NV-QT', 'Lý Nhân Viên Mới')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'tenant_admin' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'QT-1'`);
  const grants = () => sql(`SELECT g.role || ':' || coalesce(l.code, '-') || ':' || coalesce(to_char(g.expires_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI'), '-')
                              FROM iam.role_grant g JOIN iam.person p ON p.id = g.person_id LEFT JOIN iam.library l ON l.id = g.library_id
                             WHERE p.tenant_id = ${tenant} AND p.external_id = 'NV-QT'`).trim();

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'QT-1', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/cau-hinh\/phan-quyen$/);
  assert.equal(await page.getByRole('link', { name: 'Biểu ghi' }).count(), 0); // quản trị không tự có quyền biên mục
  await page.getByRole('link', { name: 'Đăng nhập' }).waitFor();

  // Cấp vai trò: tra mã thấy tên rồi mới cấp
  const form = page.getByRole('form', { name: 'Cấp vai trò' });
  await form.getByLabel('Mã cán bộ hoặc sinh viên').fill('NV-QT');
  await form.getByRole('button', { name: 'Tra' }).click();
  await form.getByText('Lý Nhân Viên Mới, đang hoạt động, chưa đăng nhập lần nào').waitFor();
  await form.getByLabel('Vai trò').selectOption({ label: 'Quản lý tài khoản bạn đọc' });
  assert.equal(await form.getByLabel('Phạm vi').isDisabled(), true);
  await form.getByLabel('Vai trò').selectOption({ label: 'Biên mục' });
  await form.getByLabel('Phạm vi').selectOption({ label: 'Cơ sở chính' });
  await form.getByLabel('Hết hạn (không bắt buộc)').fill('2030-12-31');
  await shot(page, 'phan-quyen-cap');
  await form.getByRole('button', { name: 'Cấp vai trò' }).click();
  await page.getByText('Đã cấp vai trò Biên mục cho Lý Nhân Viên Mới.', { exact: false }).waitFor();
  assert.equal(grants(), 'cataloger:CS1:2031-01-01 00:00');
  const row = page.getByRole('row').filter({ hasText: 'Lý Nhân Viên Mới' });
  await row.getByText('Hết ngày 31/12/2030').waitFor();
  await row.getByText('Cơ sở chính').waitFor();

  // Không tự cấp cho mình
  await form.getByLabel('Mã cán bộ hoặc sinh viên').fill('QT-1');
  await form.getByLabel('Vai trò').selectOption({ label: 'Biên mục' });
  await form.getByRole('button', { name: 'Cấp vai trò' }).click();
  await form.getByText('Không tự cấp vai trò cho chính mình.', { exact: false }).waitFor();
  await shot(page, 'phan-quyen');

  // Thu hồi phải bấm hai lần
  await row.getByRole('button', { name: 'Thu hồi vai trò Biên mục của Lý Nhân Viên Mới' }).click();
  await row.getByRole('button', { name: 'Thu hồi ngay vai trò Biên mục của Lý Nhân Viên Mới' }).click();
  await page.getByText('Đã thu hồi vai trò Biên mục của Lý Nhân Viên Mới.').waitFor();
  assert.equal(grants(), '');
  // Quản trị trường cuối cùng không tự thu hồi được
  const mine = page.getByRole('row').filter({ hasText: 'Hoàng Quản Trị' });
  await mine.getByRole('button', { name: /^Thu hồi vai trò/ }).click();
  await mine.getByRole('button', { name: /^Thu hồi ngay/ }).click();
  await mine.getByText('Đây là quản trị trường cuối cùng còn hiệu lực.', { exact: false }).waitFor();
  console.log('Quản trị trường: tra đúng mã rồi cấp vai trò theo cơ sở có hạn, không tự cấp cho mình, thu hồi; không mất quản trị cuối cùng');

  // Cấu hình đăng nhập
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await page.waitForURL(/\/cau-hinh\/dang-nhap$/);
  const scope = page.getByLabel('Scope');
  assert.equal(await scope.inputValue(), 'openid profile email');
  await page.getByLabel('Máy chủ định danh (issuer)').fill('https://dangnhap.khac.example/oauth2/token');
  const save = page.getByRole('button', { name: 'Lưu' });
  await page.getByText('Tôi đã thử cấu hình mới trên máy chủ định danh của trường').waitFor();
  assert.equal(await save.isDisabled(), true);
  await shot(page, 'dang-nhap-xac-nhan');
  await page.getByLabel('Máy chủ định danh (issuer)').fill(idp.issuer); // không đổi thật, kẻo bài thử sau không đăng nhập được
  assert.equal(await page.getByText('Tôi đã thử cấu hình mới').count(), 0);
  await scope.fill('profile');
  await save.click();
  await page.getByText('Scope phải có openid').waitFor();
  await scope.fill('openid profile email ma_sv');
  await save.click();
  await page.getByText('Đã lưu. Có hiệu lực trong khoảng 1 phút', { exact: false }).waitFor();
  assert.equal(sql(`SELECT config->>'scope' FROM tenancy.integration WHERE tenant_id = ${tenant} AND kind = 'oidc'`).trim(), 'openid profile email ma_sv');
  await scope.fill('openid profile email');
  await save.click();
  await page.getByText('Đã lưu.', { exact: false }).waitFor();
  await shot(page, 'dang-nhap');
  assert.equal(sql(`SELECT count(*) FROM platform.audit_log WHERE tenant_id = ${tenant} AND action = 'tenancy.login.updated'`).trim(), '2');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://${admin}:${adminPort}/cau-hinh/phan-quyen`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'phan-quyen-dien-thoai');
  await page.context().close();
  console.log('Quản trị trường: sửa cấu hình đăng nhập, sai thì chỉ đúng chỗ, đổi máy chủ định danh phải xác nhận; điện thoại không tràn ngang');
}
