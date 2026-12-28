// API công khai (docs/dac-ta/api-cong-khai.md, mục 4) bằng trình duyệt thật: ba màn hình Giới hạn tốc độ, Kết nối máy, Nhật ký thao tác.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function apiCongKhai({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'API-1', 'Đỗ Quản Lý API')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, r FROM iam.person, unnest(ARRAY['api_admin', 'auditor']) r WHERE tenant_id = ${tenant} AND external_id = 'API-1'`);
  const page = await open();
  idp.user = { sub: randomUUID(), code: 'API-1', amr: ['totp'] };
  const at = (path) => `http://${admin}:${adminPort}${path}`;
  await page.goto(at('/api/auth/login?ve=/'));
  await page.waitForURL(/\/gioi-han-toc-do$/);

  // Giới hạn tốc độ
  await page.getByText('Chưa có ngoại lệ nào', { exact: false }).waitFor();
  const form = page.getByRole('region', { name: 'Thêm ngoại lệ' });
  await form.getByLabel('Loại').selectOption({ label: 'Dải IP của LMS' });
  await form.getByLabel('Dải IP', { exact: true }).fill('192.0.2.0/24');
  await form.getByLabel('Số lần mỗi giây').fill('900000');
  await form.getByLabel('Dồn tối đa').fill('200');
  await form.getByRole('button', { name: 'Thêm ngoại lệ' }).click();
  await form.getByText('Không được cao hơn trần của trường', { exact: false }).waitFor();
  await form.getByLabel('Số lần mỗi giây').fill('40');
  await form.getByRole('button', { name: 'Thêm ngoại lệ' }).click();
  await page.getByText('Đã thêm ngoại lệ.').waitFor();
  await page.getByRole('region', { name: 'Các ngoại lệ' }).getByText('192.0.2.0/24').waitFor();
  await form.getByLabel('Loại').selectOption({ label: 'Dải IP của LMS' });
  await form.getByLabel('Dải IP', { exact: true }).fill('192.0.2.128/25');
  await form.getByLabel('Số lần mỗi giây').fill('10');
  await form.getByLabel('Dồn tối đa').fill('10');
  await form.getByRole('button', { name: 'Thêm ngoại lệ' }).click();
  await form.getByText('Dải IP chồng lên', { exact: false }).waitFor();
  await shot(page, 'gioi-han-toc-do');

  // Đổi chế độ phải xác nhận; về lại "chỉ theo dõi" để không chặn các bài thử sau.
  const mode = page.getByRole('region', { name: 'Chế độ' });
  await mode.getByLabel('Chặn khi vượt').check();
  await mode.getByRole('button', { name: 'Đổi chế độ' }).click();
  await page.getByRole('dialog').getByText('Vượt hạn mức thì API trả lỗi 429').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Đổi chế độ' }).click();
  await page.getByText('Đã đổi sang chế độ “Chặn khi vượt”.').waitFor();
  await mode.getByText('Đang: Chặn khi vượt').waitFor();
  await mode.getByLabel('Chỉ theo dõi').check();
  await mode.getByRole('button', { name: 'Đổi chế độ' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Đổi chế độ' }).click();
  await mode.getByText('Đang: Chỉ theo dõi').waitFor();

  // Kết nối máy
  await page.goto(at('/ket-noi-may'));
  await page.getByText('Chưa khai máy nào').first().waitFor();
  const machine = page.getByRole('region', { name: 'Khai máy mới' });
  await machine.getByRole('button', { name: 'Khai máy' }).click();
  await machine.getByText('Chọn ít nhất một scope', { exact: false }).waitFor();
  await machine.getByLabel('Tên', { exact: true }).fill('LMS thử');
  await machine.getByLabel('Client id').fill('lms-thu');
  await machine.getByLabel(/instances:read/).check();
  await machine.getByRole('button', { name: 'Khai máy' }).click();
  await page.getByText('Đã khai “LMS thử”.').waitFor();
  const list = page.getByRole('region', { name: /^Máy đã khai/ });
  await list.getByText('Chưa ghi người phụ trách').waitFor();
  await list.getByText('Chưa dùng 90 ngày', { exact: false }).count();
  await shot(page, 'ket-noi-may');
  await list.getByRole('button', { name: 'Xoá LMS thử' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Gõ lại tên máy', { exact: false }).fill('lms');
  assert.equal(await dialog.getByRole('button', { name: 'Xoá máy' }).isDisabled(), true);
  await dialog.getByLabel('Gõ lại tên máy', { exact: false }).fill('LMS thử');
  await dialog.getByRole('button', { name: 'Xoá máy' }).click();
  await page.getByText('Chưa khai máy nào').first().waitFor();

  // Nhật ký thao tác
  await page.goto(at('/nhat-ky'));
  const table = page.getByRole('region', { name: 'Danh sách thao tác' });
  await table.getByText('Thêm ngoại lệ giới hạn tốc độ').first().waitFor();
  await table.getByText('Khai máy gọi API').first().waitFor();
  await shot(page, 'nhat-ky');
  await page.getByRole('button', { name: 'Xuất CSV' }).click();
  await page.getByText('Hãy chọn cả “Từ ngày” và “Đến hết ngày”', { exact: false }).waitFor();
  await page.getByLabel('Hành động').fill('khong.co.gi');
  await page.getByRole('button', { name: 'Lọc', exact: true }).click();
  await page.getByText('Không có thao tác nào khớp bộ lọc.').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await page.close();
}
