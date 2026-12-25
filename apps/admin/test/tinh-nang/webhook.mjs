// Webhook (docs/dac-ta/events.md, mục 4) bằng trình duyệt thật và worker thật: người có vai trò webhook_admin khai nơi nhận,
// thấy khoá một lần, gửi thử, đổi khoá, tắt, xoá. Gửi thành công và chữ ký thì kiểm ở apps/api/test/webhook.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export default async function webhook({ open, shot, admin, adminPort, slug, sql, idp, secrets }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'WH-1', 'Tạ Quản Lý Webhook')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'webhook_admin' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'WH-1'`);
  const page = await open();
  idp.user = { sub: randomUUID(), code: 'WH-1', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/webhook$/);
  await page.getByText('Người vận hành chưa đặt khoá ký webhook cho trường', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Thêm nơi nhận' }).count(), 0);

  writeFileSync(join(secrets, slug, 'webhook-key'), `${'k'.repeat(48)}\n`);
  await page.reload();
  const form = page.getByRole('region', { name: 'Thêm nơi nhận' });
  await form.getByLabel('Tên hệ thống').fill('LMS của trường');
  await form.getByLabel('Địa chỉ nhận').fill('https://10.1.2.3/nhan');
  await form.getByRole('button', { name: 'Thêm nơi nhận' }).click();
  await form.getByText('Máy chủ này nằm trong mạng nội bộ.', { exact: false }).waitFor();
  await form.getByText('Hãy chọn ít nhất một loại sự kiện trong danh sách').waitFor();
  await form.getByLabel('Địa chỉ nhận').fill('https://lms.khong-co.invalid/nhan');
  await form.getByLabel('Cho mượn sách').check();
  await form.getByRole('button', { name: 'Thêm nơi nhận' }).click();
  const secret = page.locator('code', { hasText: 'whsec_' });
  const first = await secret.textContent();
  await shot(page, 'webhook-khoa');
  await page.getByRole('button', { name: 'Đã chép xong' }).click();
  assert.equal(await secret.count(), 0);

  // Gửi thử tới tên miền không có: worker thật thử gửi rồi báo lỗi lên màn hình
  const endpoint = page.getByRole('region', { name: 'LMS của trường' });
  await endpoint.getByRole('button', { name: 'Gửi thử' }).click();
  await endpoint.getByText('Đã xếp hàng một sự kiện thử.', { exact: false }).waitFor();
  for (let i = 0; !(await endpoint.getByText(/^Gửi thử: Không (tìm thấy|phân giải được) tên miền \(1 sự kiện\)$/).count()); i++) {
    assert.ok(i < 40, 'worker không gửi webhook');
    await page.waitForTimeout(500);
    await endpoint.getByRole('button', { name: 'Xem lại kết quả' }).click();
  }
  await shot(page, 'webhook');

  page.once('dialog', (dialog) => dialog.accept());
  await endpoint.getByRole('button', { name: 'Đổi khoá' }).click();
  await endpoint.getByText('Khoá cũ còn dùng được tới', { exact: false }).waitFor();
  assert.notEqual(await secret.textContent(), first);
  await endpoint.getByText('Sửa', { exact: true }).click();
  await endpoint.getByLabel('Đang dùng nơi nhận này').uncheck();
  await endpoint.getByRole('button', { name: 'Lưu' }).click();
  await endpoint.getByText('Đang tắt').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'webhook-dien-thoai');
  page.once('dialog', (dialog) => dialog.accept());
  await endpoint.getByRole('button', { name: 'Xoá' }).click();
  await page.getByText('Chưa có nơi nhận nào.').waitFor();
  assert.equal(sql(`SELECT string_agg(replace(action, 'platform.webhook.', ''), ',' ORDER BY id) FROM platform.audit_log WHERE tenant_id = ${tenant} AND action LIKE 'platform.webhook.%'`).trim(), 'created,key_rotated,updated,deleted');
  await page.context().close();
  console.log('Webhook: khai nơi nhận, chặn địa chỉ nội bộ, khoá hiện một lần, gửi thử thấy lỗi, đổi khoá, tắt, xoá');
}
