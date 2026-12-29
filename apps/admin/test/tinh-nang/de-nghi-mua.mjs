// Đề nghị mua của bạn đọc (docs/dac-ta/serials-bo-sung.md, mục 4.3, 4.4) bằng trình duyệt thật: cờ tắt thì không hiện; bạn đọc
// gõ ISBN thấy "Thư viện đã có tài liệu này", gửi đề nghị, thấy trạng thái; thủ thư chấp nhận ở hàng chờ; bạn đọc thấy kết quả.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function deNghiMua({ open, shot, web, webPort, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'DN-QL', 'Hà Hàng Chờ'), (${tenant}, 'DN-1', 'Mai Đề Nghị')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'acquisitions' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'DN-QL'`);
  sql(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES (${tenant}, 'DN-K', '{"vi":"Khoa Thử Đề Nghị"}') ON CONFLICT DO NOTHING`);
  const have = randomUUID();
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES (${tenant}, '${have}', 'book', 'Kinh tế vi mô đã có', 'public', now())`);
  sql(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES (${tenant}, '${have}', 'isbn', '9786040000002')`);

  const portal = `http://${web}:${webPort}`;
  const office = `http://${admin}:${adminPort}`;
  const enter = async (code, address) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(address);
    return page;
  };

  // Cờ tắt: trang tài khoản không có phần này, trang riêng báo chưa mở, hàng chờ báo tắt.
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'acquisitions', false) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = false`);
  const reader = await enter('DN-1', `${portal}/api/auth/login?ve=/tai-khoan`);
  await reader.getByRole('heading', { name: 'Tài khoản của bạn' }).waitFor();
  assert.equal(await reader.getByRole('heading', { name: 'Đề nghị mua của tôi' }).count(), 0, 'cờ tắt mà vẫn có phần đề nghị mua');
  await reader.goto(`${portal}/tai-khoan/de-nghi-mua`);
  await reader.getByText('Thư viện chưa mở tính năng đề nghị mua.').waitFor();
  const clerk = await enter('DN-QL', `${office}/api/auth/login?ve=/de-nghi-mua`);
  await clerk.getByText('Đang tắt nên chưa xử lý được.').waitFor();
  sql(`UPDATE platform.feature SET enabled = true WHERE tenant_id = ${tenant} AND key = 'acquisitions'`);

  // Bạn đọc gửi đề nghị.
  await reader.goto(`${portal}/tai-khoan`);
  await reader.getByRole('heading', { name: 'Đề nghị mua của tôi' }).waitFor();
  await reader.getByRole('link', { name: 'Gửi và xem đề nghị mua' }).click();
  await reader.getByText('Bạn chưa có đề nghị nào.').waitFor();
  await reader.getByLabel('Nhan đề').fill('Kinh tế vi mô');
  await reader.getByLabel('ISBN hoặc ISSN').fill('978-604-0-00000-2');
  const have_ = reader.getByRole('status').filter({ hasText: 'Thư viện đã có tài liệu này' });
  await have_.getByRole('link', { name: 'Kinh tế vi mô đã có' }).waitFor();
  await have_.getByLabel('Thư viện đã có nhưng tôi cần thêm bản').check();
  await reader.getByLabel('Vì sao thư viện nên mua?').fill('Lớp đông, thiếu giáo trình');
  await shot(reader, 'de-nghi-mua-gui');
  await reader.getByRole('button', { name: 'Gửi đề nghị' }).click();
  await reader.getByText('Đã gửi, chờ thư viện xem').waitFor();
  await reader.getByText('Kinh tế vi mô', { exact: true }).waitFor();
  // Gửi lại cùng ISBN: báo đã đề nghị và ngày gửi lại được.
  await reader.getByLabel('Nhan đề').fill('Kinh tế vi mô');
  await reader.getByLabel('ISBN hoặc ISSN').fill('9786040000002');
  await reader.getByRole('button', { name: 'Gửi đề nghị' }).click();
  await reader.getByRole('alert').filter({ hasText: 'Bạn đã đề nghị tài liệu này ngày' }).waitFor();
  await reader.setViewportSize({ width: 390, height: 844 });
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await reader.setViewportSize({ width: 1280, height: 900 });

  // Thủ thư thấy ở hàng chờ và chấp nhận.
  await clerk.goto(`${office}/de-nghi-mua`);
  await clerk.getByRole('button', { name: 'Kinh tế vi mô', exact: true }).click();
  const detail = clerk.getByRole('complementary', { name: 'Chi tiết: Kinh tế vi mô' });
  await detail.getByText('Mai Đề Nghị').waitFor();
  await detail.getByText('Lớp đông, thiếu giáo trình').waitFor();
  await detail.getByRole('link', { name: 'Kinh tế vi mô đã có' }).waitFor();
  await detail.getByLabel('Khoa').selectOption('DN-K');
  await detail.getByLabel('Số bản').fill('2');
  await detail.getByLabel('Đơn giá dự kiến (đồng)').fill('150.000');
  await shot(clerk, 'de-nghi-mua-hang-cho');
  await detail.getByRole('button', { name: 'Chấp nhận và tạo đề nghị mua' }).click();
  await clerk.getByText('Không có đề nghị nào đang chờ.').waitFor();
  assert.equal(sql(`SELECT status || '/' || quantity || '/' || unit_price FROM acquisition.request WHERE tenant_id = ${tenant} AND title = 'Kinh tế vi mô'`).trim(), 'submitted/2/150000');

  await reader.goto(`${portal}/tai-khoan/de-nghi-mua`);
  await reader.getByText('Thư viện đã chấp nhận và chuyển sang mua').waitFor();
  assert.equal(await reader.getByRole('button', { name: 'Rút đề nghị' }).count(), 0, 'đã trả lời mà vẫn rút được');

  sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'acquisitions'`);
  await reader.context().close();
  await clerk.context().close();
  console.log('Đề nghị mua: bạn đọc gửi, thấy khung "đã có", thủ thư chấp nhận, bạn đọc thấy kết quả; cờ tắt thì ẩn');
}
