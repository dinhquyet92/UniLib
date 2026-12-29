// Báo cáo thư viện và gói gửi Thư viện Quốc gia (docs/dac-ta/phap-ly-vn.md, mục 3.7, 3.8, 4) bằng trình duyệt thật: cờ tắt, nhập cơ sở,
// ngưỡng chưa đối chiếu thì không ra "Đạt", xác nhận rồi mới ra, chốt, bản in A4, lập đợt gửi, tải gói, ghi nhận nộp luận án.
// Việc worker chép toàn văn do apps/api/test/compliance.test.ts thử với kho thật.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import axe from 'axe-core';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function baoCaoThuVien({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const office = `http://${admin}:${adminPort}`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'BC-LAP', 'Hồ Lập Báo Cáo')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'compliance_reporter' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'BC-LAP'`);
  const [thesis, hidden] = [randomUUID(), randomUUID()];
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, language, published_year, visibility, first_public_at) VALUES
         (${tenant}, '${thesis}', 'thesis', 'Luận án thử gửi thư viện', 'vi', 2025, 'public', now()),
         (${tenant}, '${hidden}', 'thesis', 'Luận án phải giữ kín', 'vi', 2025, 'withdrawn', now());
       INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, role) VALUES (${tenant}, '${thesis}', 1, 'Vũ Thử Nghiệm', 'author');`);
  const accessible = async (page, name) => {
    const found = await quet(page, axe.source, name);
    assert.equal(found.length, 0, `Trợ năng, ${name}: ${JSON.stringify(found, null, 1)}`);
  };

  idp.user = { sub: randomUUID(), code: 'BC-LAP', amr: ['totp'] };
  const page = await open();
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(`${office}/api/auth/login?ve=/bao-cao-thu-vien`);
  await page.getByText('Tính năng chưa bật cho trường này', { exact: false }).waitFor();
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'compliance_reports', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  await page.reload();

  // Ngưỡng nạp sẵn chưa ai đối chiếu: không dòng nào ra "Đạt".
  const table = page.getByRole('region', { name: 'Chỉ số theo thông tư' });
  await table.getByText('Chưa đối chiếu với văn bản gốc').first().waitFor();
  assert.equal(await table.getByText('Đạt', { exact: true }).count(), 0, 'chưa đối chiếu mà đã ra "Đạt"');
  const reading = table.getByRole('row').filter({ hasText: 'Tổng diện tích phòng đọc' });
  await reading.getByText('Chưa có số liệu').first().waitFor();
  await shot(page, 'bao-cao-thu-vien');
  await accessible(page, 'quản trị/báo cáo thư viện');

  // Nhập mọi cơ sở: sai thì báo ở đúng ô, đúng thì lưu.
  await page.getByRole('navigation', { name: 'Phần của báo cáo' }).getByRole('link', { name: 'Cơ sở và nội sinh' }).click();
  const forms = page.getByRole('form', { name: /^Số liệu của/ });
  await forms.first().waitFor();
  await forms.first().getByLabel('Chỗ ngồi').fill('-1');
  await forms.first().getByRole('button', { name: 'Lưu số liệu' }).click();
  await forms.first().getByText('Nhập số chỗ ngồi', { exact: false }).waitFor();
  for (let i = 0; i < (await forms.count()); i++) {
    await forms.nth(i).getByLabel('Chỗ ngồi').fill('100');
    await forms.nth(i).getByLabel('Diện tích phòng đọc (m²)').fill('250,5');
    await forms.nth(i).getByRole('button', { name: 'Lưu số liệu' }).click();
    await forms.nth(i).getByText('Đã lưu số liệu', { exact: false }).waitFor();
  }
  await accessible(page, 'quản trị/báo cáo thư viện, cơ sở');

  // Xác nhận một ngưỡng rồi mới có kết luận.
  await page.goto(`${office}/bao-cao-thu-vien`);
  await reading.getByText('Chưa kết luận').waitFor();
  await page.getByRole('navigation', { name: 'Phần của báo cáo' }).getByRole('link', { name: 'Ngưỡng' }).click();
  await page.getByRole('button', { name: 'Xác nhận đã đối chiếu: Tổng diện tích phòng đọc' }).click();
  await page.getByText('Hồ Lập Báo Cáo', { exact: false }).nth(1).waitFor();
  await page.getByRole('button', { name: 'Sửa ngưỡng: Diện tích kho mở' }).click();
  await accessible(page, 'quản trị/báo cáo thư viện, ngưỡng');
  await page.goto(`${office}/bao-cao-thu-vien`);
  await reading.getByText('Đạt', { exact: true }).waitFor();

  // Chốt, rồi bản in A4 của bản đã chốt.
  await page.getByRole('button', { name: /^Chốt báo cáo năm/ }).click();
  await page.getByRole('heading', { name: 'Bản 1', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Chốt bản 2' }).click();
  await page.getByText('Nêu lý do chốt lại').waitFor();
  await page.getByRole('link', { name: 'Xem và in bản 1' }).click();
  await page.getByText('Bản 1, chốt', { exact: false }).waitFor();
  await accessible(page, 'quản trị/bản in báo cáo thư viện');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.getByRole('navigation', { name: 'Nghiệp vụ' }).isVisible(), false, 'bản in còn menu');
  await page.getByText('Phụ trách thư viện').waitFor();
  await page.emulateMedia({ media: null });
  const [excel] = await Promise.all([
    page.waitForEvent('download'),
    page.goto(`${office}/bao-cao-thu-vien`).then(() => page.getByRole('link', { name: 'Tải Excel', exact: true }).click()),
  ]);
  assert.match(excel.suggestedFilename(), /^bao-cao-thu-vien-\d{4}-nhap\.xlsx$/);

  // Gói gửi Thư viện Quốc gia: đếm thử, lập, tải, ghi nhận đã gửi.
  await page.goto(`${office}/gui-thu-vien-quoc-gia`);
  await page.getByRole('button', { name: 'Đếm thử' }).click();
  await page.getByText('biểu ghi vào gói', { exact: false }).waitFor();
  await accessible(page, 'quản trị/gửi Thư viện Quốc gia');
  await page.getByLabel('Tên đợt').fill('Đợt trình duyệt');
  await page.getByRole('button', { name: 'Lập đợt' }).click();
  await page.getByRole('heading', { name: 'Đợt trình duyệt', level: 1 }).waitFor();
  await page.getByText('Tài liệu bị hạn chế').first().waitFor();
  assert.equal(await page.getByText('Luận án phải giữ kín').count(), 0, 'lộ nhan đề tài liệu bị hạn chế');
  await accessible(page, 'quản trị/đợt gửi Thư viện Quốc gia');
  const [pack] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Tải gói ZIP' }).click()]);
  const data = await readFile(await pack.path());
  assert.ok(data.includes('Luận án thử gửi thư viện') && data.includes('manifest.json'));
  assert.ok(!data.includes('Luận án phải giữ kín') && !data.includes(hidden), 'tài liệu bị hạn chế vào gói');
  await page.getByRole('button', { name: 'Ghi nhận đã gửi' }).click();
  await page.getByLabel('Số biên nhận').fill('BN-01');
  await page.getByRole('button', { name: 'Ghi biên nhận' }).click();
  await page.getByText('Chọn ngày trên biên nhận', { exact: false }).waitFor();
  await shot(page, 'gui-thu-vien-quoc-gia');

  // Nộp luận án: thiếu thông tin thì báo, đủ thì ghi.
  await page.goto(`${office}/gui-thu-vien-quoc-gia/luan-an`);
  const row = page.getByRole('listitem').filter({ hasText: 'Luận án thử gửi thư viện' });
  await row.getByRole('button', { name: /^Ghi nhận tình trạng nộp/ }).click();
  await row.getByRole('combobox', { name: 'Tình trạng' }).selectOption('submitted');
  await row.getByRole('button', { name: 'Lưu tình trạng' }).click();
  await row.getByText('Nhập số biên nhận', { exact: false }).waitFor();
  await accessible(page, 'quản trị/nộp luận án');
  await row.getByLabel('Số biên nhận').fill('TV-77');
  await row.getByLabel('Ngày nộp').fill('2026-01-15');
  await row.getByRole('button', { name: 'Lưu tình trạng' }).click();
  await row.getByText('Biên nhận TV-77', { exact: false }).waitFor();

  // Điện thoại: không tràn ngang.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/bao-cao-thu-vien', '/bao-cao-thu-vien/ho-so', '/gui-thu-vien-quoc-gia', '/gui-thu-vien-quoc-gia/luan-an']) {
    await page.goto(`${office}${path}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `tràn ngang trên điện thoại: ${path}`);
  }
  await shot(page, 'gui-thu-vien-quoc-gia-dien-thoai');
  await page.context().close();
}
