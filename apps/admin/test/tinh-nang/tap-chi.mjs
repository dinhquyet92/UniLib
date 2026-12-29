// Tạp chí định kỳ (docs/dac-ta/serials-bo-sung.md, mục 4.1) bằng trình duyệt thật: thêm đăng ký, đặt chu kỳ và xem thử,
// sinh số dự kiến, nhận số ra bản in, rồi đòi một số chậm; cờ tắt thì chỉ báo "Tính năng chưa bật".
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function tapChi({ open, shot, staff, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const base = `http://${admin}:${adminPort}`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TCD-1', 'Vũ Tạp Chí')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'serials_clerk' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TCD-1'`);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'serials', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  sql(`INSERT INTO acquisition.vendor (tenant_id, code, name) VALUES (${tenant}, 'TC-NCC', 'Nhà cung cấp tạp chí thử')`);
  const journal = randomUUID();
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility) VALUES (${tenant}, '${journal}', 'journal', 'Tạp chí Cơ học thử', 'staff')`);
  sql(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES (${tenant}, '${journal}', 'issn', '12345679')`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'TCD-1', amr: ['totp'] };
  await page.goto(`${base}/api/auth/login?ve=/tap-chi`);
  await page.waitForURL(/\/tap-chi$/);
  await page.getByRole('heading', { name: 'Chưa có đăng ký tạp chí nào' }).waitFor();
  await page.getByRole('link', { name: 'Thêm đăng ký' }).first().click();
  await page.waitForURL(/\/tap-chi\/moi$/);

  // Thêm đăng ký: tìm biểu ghi theo nhan đề, chọn nhà cung cấp, đặt tiền tố mã vạch.
  const add = page.getByRole('form', { name: 'Thêm đăng ký' });
  await add.getByLabel('Tìm theo nhan đề hoặc ISSN').fill('Cơ học');
  await add.getByRole('button', { name: 'Tìm', exact: true }).click();
  await add.getByLabel('Tạp chí Cơ học thử, ISSN 12345679').check();
  await add.getByLabel('Nhà cung cấp').selectOption({ label: 'Nhà cung cấp tạp chí thử' });
  await add.getByLabel('Tiền tố mã vạch').fill('TCC');
  await add.getByRole('button', { name: 'Thêm đăng ký' }).click();
  await page.waitForURL(/\/tap-chi\/[0-9a-f-]{36}$/);
  const subscription = page.url().split('/').at(-1);
  await page.getByRole('heading', { level: 1, name: 'Tạp chí Cơ học thử' }).waitFor();

  // Thẻ chu kỳ: xem thử 5 số cập nhật ngay khi sửa, rồi lưu và sinh số.
  const cycle = page.getByRole('form', { name: 'Chu kỳ phát hành' });
  await cycle.getByLabel('Ngày dự kiến nhận số đầu').fill('2030-03-15');
  await cycle.getByLabel('Số số mỗi tập').fill('12');
  const preview = page.getByRole('region', { name: 'Xem thử 5 số đầu' });
  await preview.getByText('v.1 no.1 (2030-03), dự kiến nhận 15/03/2030').waitFor();
  await preview.getByText('v.1 no.5 (2030-07)', { exact: false }).waitFor();
  await cycle.getByLabel('Số số mỗi tập').fill('2');
  await preview.getByText('v.2 no.1 (2030-05)', { exact: false }).waitFor();
  await cycle.getByLabel('Số số mỗi tập').fill('12');
  await preview.getByText('v.1 no.5 (2030-07)', { exact: false }).waitFor();
  assert.equal(Number(sql(`SELECT count(*) FROM serial.issue WHERE subscription_id = '${subscription}'`)), 0, 'xem thử không được ghi số nào');
  await cycle.getByRole('button', { name: 'Lưu chu kỳ' }).click();
  await cycle.getByText('Đã lưu chu kỳ.').waitFor();
  const forecast = page.getByRole('form', { name: 'Sinh số dự kiến' });
  await forecast.getByLabel('Sinh số dự kiến đến ngày').fill('2030-06-30');
  await forecast.getByRole('button', { name: 'Sinh số' }).click();
  await forecast.getByText('Đã sinh 4 số.').waitFor();
  await forecast.getByRole('button', { name: 'Sinh số' }).click();
  await forecast.getByText('Không có số mới').waitFor();
  assert.equal(Number(sql(`SELECT count(*) FROM serial.issue WHERE subscription_id = '${subscription}'`)), 4);
  await shot(page, 'tap-chi-chu-ky');

  // Thẻ nhận số: số đầu ra bản in với mã vạch gợi ý.
  await page.getByRole('link', { name: /^Nhận số/ }).click();
  await page.waitForURL(/the=nhan-so/);
  const first = page.getByRole('row', { name: /v\.1 no\.1 \(2030-03\)/ });
  await first.getByRole('button', { name: 'Nhận số' }).click();
  const receive = page.getByRole('form', { name: 'Nhận v.1 no.1 (2030-03)' });
  assert.equal(await receive.getByLabel('Mã vạch').inputValue(), 'TCC-1');
  await receive.getByRole('button', { name: 'Ghi nhận' }).click();
  await page.getByText('Đã nhận v.1 no.1 (2030-03), mã vạch TCC-1.').waitFor();
  await page.getByRole('row', { name: /v\.1 no\.1 \(2030-03\)/ }).waitFor({ state: 'detached' });
  assert.equal(sql(`SELECT i.status || ' ' || t.barcode || ' ' || t.loan_type FROM serial.issue i JOIN catalog.item t ON t.tenant_id = i.tenant_id AND t.id = i.item_id WHERE i.subscription_id = '${subscription}'`).trim(), 'arrived TCC-1 reference');
  await shot(page, 'tap-chi-nhan-so');

  // Thủ thư biên mục thấy ngay bản in vừa tạo.
  await staff.goto(`${base}/bien-muc/${journal}`);
  await staff.getByText('TCC-1').first().waitFor();

  // Số chậm: đòi số, rồi ghi lại sau khi gửi.
  sql(`UPDATE serial.issue SET status = 'late', expected_on = current_date - 40 WHERE subscription_id = '${subscription}' AND seq = 2`);
  await page.goto(`${base}/tap-chi/${subscription}?the=thieu-dong`);
  const claims = page.getByRole('region', { name: 'Số thiếu và đòi số' });
  const row = claims.getByRole('row', { name: /v\.1 no\.2/ });
  await row.getByText('Chậm', { exact: true }).waitFor();
  await row.getByRole('checkbox').check();
  await claims.getByRole('link', { name: 'Tải CSV đòi 1 số' }).waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await claims.getByRole('button', { name: 'Đã gửi đòi' }).click();
  await claims.getByText('Đã ghi 1 lần đòi.').waitFor();
  await claims.getByRole('row', { name: /v\.1 no\.2/ }).getByText('Đã đòi', { exact: true }).waitFor();
  await shot(page, 'tap-chi-thieu-dong');
  await page.goto(`${base}/tap-chi`);
  await page.getByRole('cell', { name: 'Nhà cung cấp tạp chí thử' }).waitFor();
  await page.getByText('1 số chậm quá hạn đòi').waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');

  // Cờ tắt thì chỉ báo chưa bật, không ghi được gì.
  sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'serials'`);
  await page.goto(`${base}/tap-chi`);
  await page.getByText('Tính năng chưa bật', { exact: false }).waitFor();
  await page.context().close();
  console.log('Tạp chí định kỳ: thêm đăng ký, đặt chu kỳ và xem thử, sinh số, nhận số ra bản in, đòi số chậm; cờ tắt thì báo chưa bật');
}
