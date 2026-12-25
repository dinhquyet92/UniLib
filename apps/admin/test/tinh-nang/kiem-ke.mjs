// Kiểm kê kho (docs/dac-ta/inventory.md, mục 5) bằng trình duyệt thật: mở đợt, quét từng cuốn như đầu đọc và dán cả danh
// sách, chốt, xem chênh lệch và tải CSV.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export default async function kiemKe({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'KK-TK', 'Đỗ Thủ Kho')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'inventory_clerk' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'KK-TK'`);
  sql(`WITH book AS (INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES (${tenant}, 'book', 'Sức bền vật liệu', 'staff') RETURNING tenant_id, id)
       INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf)
       SELECT book.tenant_id, book.id, l.id, c.barcode, c.shelf FROM book JOIN iam.library l ON l.tenant_id = book.tenant_id AND l.code = 'CS1',
              (VALUES ('KK-001', 'KK-01'), ('KK-002', 'KK-01'), ('KK-003', 'KK-02'), ('KK-004', 'KK-02')) c(barcode, shelf)`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'KK-TK', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/kiem-ke$/);
  await page.getByRole('button', { name: 'Mở đợt' }).click();
  await page.getByText('Hãy đặt tên đợt', { exact: false }).waitFor();
  await page.getByLabel('Cơ sở').selectOption({ label: 'Cơ sở chính' });
  await page.getByLabel('Tên đợt').fill('Kệ KK cuối kỳ');
  await page.getByLabel('Chỉ các kệ bắt đầu bằng').fill('KK-');
  await page.getByRole('button', { name: 'Mở đợt' }).click();
  await page.waitForURL(/\/kiem-ke\/[0-9a-f-]{36}$/);

  const input = page.getByLabel('Mã vạch hoặc mã thẻ RFID');
  await page.getByLabel('Đang đứng ở kệ').fill('KK-01');
  // Gõ liên tiếp như đầu đọc, không chờ trả lời.
  for (const code of ['KK-001', 'KK-003', 'LA-9']) {
    await input.fill(code);
    await input.press('Enter');
  }
  const recent = page.getByRole('region', { name: 'Vừa quét' });
  await recent.getByText('Sai kệ').waitFor();
  await recent.getByText('Mã không có trong hệ thống').waitFor();
  await recent.getByText('Đúng chỗ').waitFor();
  await page.getByText('2 / 4').waitFor();
  await page.getByText('Dán cả danh sách từ đầu đọc cầm tay').click();
  await page.getByLabel('Danh sách mã').fill('KK-002\nKK-001\n');
  await page.getByRole('button', { name: 'Ghi cả danh sách' }).click();
  await page.getByText('3 / 4').waitFor();
  await shot(page, 'kiem-ke-quet');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'kiem-ke-dien-thoai');
  await page.setViewportSize({ width: 1280, height: 900 });

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Chốt đợt' }).click();
  const result = page.getByRole('region', { name: 'Chênh lệch' });
  await result.getByText('KK-004', { exact: false }).waitFor();
  await result.getByText('Không thấy trên kệ: 1.', { exact: false }).waitFor();
  await shot(page, 'kiem-ke-chenh-lech');
  const [download] = await Promise.all([page.waitForEvent('download'), result.getByRole('link', { name: 'Tải tệp CSV' }).click()]);
  const csv = readFileSync(await download.path(), 'utf8');
  assert.match(csv, /"Không thấy trên kệ","KK-004","Sức bền vật liệu"/);
  assert.match(csv, /"Sai kệ","KK-003"/);
  await page.getByRole('link', { name: '← Các đợt kiểm kê' }).click();
  await page.getByLabel('Cơ sở').selectOption({ label: 'Cơ sở chính' });
  await page.getByLabel('Tên đợt').fill('Mở nhầm');
  await page.getByRole('button', { name: 'Mở đợt' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Huỷ đợt' }).click();
  await page.waitForURL(/\/kiem-ke$/);
  await page.getByRole('link', { name: 'Kệ KK cuối kỳ' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Mở nhầm' }).count(), 0);
  await page.context().close();
  console.log('Kiểm kê: mở đợt, quét như đầu đọc và dán danh sách, chốt, xem chênh lệch và tải CSV');
}
