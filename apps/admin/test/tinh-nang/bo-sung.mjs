// Mua bổ sung và cơ sở dữ liệu mua (docs/dac-ta/acquisition.md, eresource.md) bằng trình duyệt thật: khai ngân sách, đề
// nghị, duyệt bị chặn khi vượt, đặt, nhận sách ra biểu ghi nháp; khai cơ sở dữ liệu, hợp đồng, nhập COUNTER.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function boSung({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'BS-1', 'Hà Bổ Sung')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, unnest(ARRAY['acquisitions','eresource_manager']) FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'BS-1'`);
  sql(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES (${tenant}, 'BS-K', '{"vi":"Khoa Thử Mua"}') ON CONFLICT DO NOTHING`);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'acquisitions', true)
       ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  const page = await open();
  idp.user = { sub: randomUUID(), code: 'BS-1', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/bo-sung$/);

  const budget = page.getByRole('region', { name: /Ngân sách năm/ });
  await budget.getByLabel('Khoa được cấp').selectOption('BS-K');
  await budget.getByLabel('Số tiền cả năm (đồng)').fill('300.000');
  await budget.getByRole('button', { name: 'Lưu ngân sách' }).click();
  await budget.getByText('Đã lưu ngân sách.').waitFor();

  const form = page.getByRole('region', { name: 'Thêm đề nghị' });
  const add = async (title, price) => {
    await form.getByLabel('Khoa đề nghị').selectOption('BS-K');
    await form.getByLabel('Nhan đề').fill(title);
    await form.getByLabel('Số bản').fill('2');
    await form.getByLabel('Đơn giá dự kiến (đồng)').fill(price);
    await form.getByRole('button', { name: 'Thêm đề nghị' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
  };
  await add('Sách thử đắt tiền', '500000');
  await add('Sách thử mua được', '100000');
  const row = (title) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: title }) });
  await row('Sách thử đắt tiền').getByRole('button', { name: 'Duyệt' }).click();
  await row('Sách thử đắt tiền').getByText('Vượt ngân sách', { exact: false }).waitFor();
  await row('Sách thử mua được').getByRole('button', { name: 'Duyệt' }).click();
  await row('Sách thử mua được').getByText('Chờ đặt').waitFor();

  const order = page.getByRole('region', { name: 'Lập đơn đặt' });
  await order.getByLabel('Nhà cung cấp').fill('Nhà sách thử');
  await order.getByRole('button', { name: 'Tạo đơn đặt' }).click();
  await row('Sách thử mua được').getByRole('button', { name: 'Ghi nhận sách về' }).click();
  await row('Sách thử mua được').getByRole('link', { name: 'Biểu ghi để biên mục' }).waitFor();
  await shot(page, 'bo-sung');
  assert.equal(sql(`SELECT visibility FROM catalog.instance WHERE tenant_id = ${tenant} AND title = 'Sách thử mua được'`).trim(), 'staff');

  await page.goto(`http://${admin}:${adminPort}/csdl-mua`);
  const create = page.getByRole('region', { name: 'Thêm cơ sở dữ liệu' });
  await create.getByLabel('Tên cơ sở dữ liệu').fill('CSDL thử');
  await create.getByRole('button', { name: 'Thêm cơ sở dữ liệu' }).click();
  const panel = page.getByRole('region', { name: 'CSDL thử', exact: true });
  await panel.getByText('Thêm hợp đồng').click();
  await panel.getByLabel('Từ ngày').fill('2026-01-01');
  await panel.getByLabel('Đến ngày').fill('2026-12-31');
  await panel.getByLabel('Giá trị (đồng)').fill('1.000.000');
  await panel.getByRole('button', { name: 'Lưu hợp đồng' }).click();
  await panel.getByRole('cell', { name: 'Chưa có số liệu' }).waitFor();
  const report = ['Report_ID\tPR', 'Release\t5.1', '', 'Platform\tMetric_Type\tJan-2026', 'X\tUnique_Item_Requests\t10'].join('\n');
  await panel.getByLabel('Nhập báo cáo COUNTER 5.1', { exact: false }).setInputFiles({ name: 'pr.tsv', mimeType: 'text/tab-separated-values', buffer: Buffer.from(report) });
  await panel.getByRole('button', { name: 'Nhập số liệu' }).click();
  await panel.getByRole('cell', { name: '100.000 đ', exact: true }).waitFor();
  await shot(page, 'csdl-mua');
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.scroll')).slice(0, 8).map((e) => e.outerHTML.slice(0, 120)));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `tràn ngang trên điện thoại: ${wide.join(' ')}`);

  sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'acquisitions'`);
  await page.context().close();
  console.log('Bổ sung: duyệt theo ngân sách, đặt, nhận ra biểu ghi nháp; CSDL mua nhập COUNTER ra chi phí mỗi lượt');
}
