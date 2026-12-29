// Báo cáo toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md, mục 4) bằng trình duyệt thật: cờ tắt, các ô số, danh sách tệp hỏng,
// kiểm lại, ghi cách xử lý (bắt buộc lý do), chấp nhận mất, cài đặt, trạng thái rỗng, trợ năng và điện thoại.
// Không có worker trong bài này: kiểm lại chỉ xếp hàng; việc kiểm thật do apps/api/test/fixity.test.ts thử với kho thật.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import axe from 'axe-core';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function baoQuan({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const office = `http://${admin}:${adminPort}`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'BQ-GIU', 'Ngô Giữ Kho Số')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'preservation' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'BQ-GIU'`);
  const bad = { title: 'Địa chất vùng ven biển (tệp lệch)', object: randomUUID(), file: randomUUID() };
  const gone = { title: 'Thuỷ văn sông Hồng (tệp mất)', object: randomUUID(), file: randomUUID() };
  const fine = { title: 'Khí hậu đồng bằng (tệp đúng)', object: randomUUID(), file: randomUUID() };
  for (const [item, state, role] of [[bad, 'mismatch', 'original'], [gone, 'missing', 'reading'], [fine, 'ok', 'original']]) {
    const instance = randomUUID();
    sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES (${tenant}, '${instance}', 'thesis', '${item.title}', 'public', now());
         INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES (${tenant}, '${item.object}', '${instance}', 'Toàn văn');
         INSERT INTO repository.file (tenant_id, id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, fixity_state, fixity_checked_at)
         VALUES (${tenant}, '${item.file}', '${item.object}', 1, '${role}', '${item.object}/1/${role}', 'application/pdf', 100, sha256('${item.file}'), 'clean', '${state}', now());`);
    if (state !== 'ok') {
      sql(`INSERT INTO preservation.fixity_check (tenant_id, file_id, bucket, outcome, attempt, expected_sha256, bytes)
           SELECT ${tenant}, '${item.file}', '${role === 'original' ? 'originals' : 'serving'}', '${state}', a, sha256('${item.file}'), 100 FROM generate_series(1, 2) a;`);
    }
  }
  const state = (item) => sql(`SELECT fixity_state FROM repository.file WHERE id = '${item.file}'`).trim();
  const accessible = async (page, name) => {
    const found = await quet(page, axe.source, name);
    assert.equal(found.length, 0, `Trợ năng, ${name}: ${JSON.stringify(found, null, 1)}`);
  };

  idp.user = { sub: randomUUID(), code: 'BQ-GIU', amr: ['totp'] };
  const page = await open();
  await page.goto(`${office}/api/auth/login?ve=/bao-quan`);

  // Cờ tắt: một dòng nói đang tắt, không có số liệu hay nút.
  await page.getByText('Tính năng bảo quản đang tắt', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Kiểm lại/ }).count(), 0);
  await shot(page, 'bao-quan-co-tat');
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'preservation', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  await page.reload();

  // Các ô số và danh sách.
  await page.getByRole('heading', { name: 'Tệp có vấn đề' }).waitFor();
  await page.getByText('Hỏng hoặc mất', { exact: true }).waitFor();
  const row = (item) => page.getByRole('row').filter({ hasText: item.title });
  await row(bad).getByText('Lệch mã băm').first().waitFor();
  await row(bad).getByText('Bản gốc').waitFor();
  await row(gone).getByText('Mất khỏi kho').first().waitFor();
  await row(gone).getByText('Bản đọc').waitFor();
  assert.equal(await row(fine).count(), 0, 'tệp đúng mà vẫn nằm trong danh sách hỏng');
  await shot(page, 'bao-quan');
  await accessible(page, 'quản trị/báo cáo toàn vẹn tệp');

  // Lọc theo loại lỗi.
  await page.getByRole('navigation', { name: 'Lọc theo loại lỗi' }).getByRole('link', { name: /^Mất khỏi kho/ }).click();
  await row(gone).waitFor();
  assert.equal(await row(bad).count(), 0);
  await page.getByRole('navigation', { name: 'Lọc theo loại lỗi' }).getByRole('link', { name: /^Tất cả/ }).click();

  // Kiểm lại: chỉ xếp hàng cho worker (xoá fixity_checked_at).
  await row(bad).getByRole('button', { name: /^Kiểm lại/ }).click();
  await page.getByText('Đã xếp hàng kiểm lại', { exact: false }).waitFor();
  assert.equal(sql(`SELECT fixity_checked_at IS NULL FROM repository.file WHERE id = '${bad.file}'`).trim(), 't');
  await row(bad).getByText('Đang chờ kiểm lại').waitFor();
  assert.equal(await row(bad).getByRole('button', { name: /^Kiểm lại/ }).isDisabled(), true);

  // Ghi cách xử lý: bắt buộc lý do; bản gốc không có lựa chọn "dựng lại".
  await row(bad).getByRole('button', { name: /^Ghi cách xử lý/ }).click();
  const form = row(bad).getByRole('form');
  const choices = await form.getByLabel('Cách đã xử lý').locator('option').allTextContents();
  assert.ok(!choices.some((text) => /dựng lại/.test(text)), 'bản gốc mà có lựa chọn dựng lại từ bản gốc');
  await form.getByRole('button', { name: 'Lưu cách xử lý' }).click();
  await form.getByText('Hãy ghi lý do hoặc cách đã làm').waitFor();
  assert.equal(state(bad), 'mismatch');
  await shot(page, 'bao-quan-ghi-cach-xu-ly');
  await form.getByLabel('Cách đã xử lý').selectOption('restored');
  await form.getByLabel('Lý do hoặc cách đã làm').fill('Lấy từ phiên bản cũ của khoá');
  await form.getByRole('button', { name: 'Lưu cách xử lý' }).click();
  await row(bad).getByText('Đã khôi phục từ bản sao lưu').waitFor();
  await row(bad).getByText(/Lấy từ phiên bản cũ của khoá/).waitFor();
  assert.equal(state(bad), 'mismatch', 'chưa kiểm lại mà đã hết báo hỏng');

  // Chấp nhận mất: tệp thành "đã mất", không còn nút.
  await row(gone).getByRole('button', { name: /^Ghi cách xử lý/ }).click();
  const lost = row(gone).getByRole('form');
  await lost.getByLabel('Cách đã xử lý').selectOption('accepted_loss');
  await lost.getByLabel('Lý do hoặc cách đã làm').fill('Tác giả không còn bản nào');
  await lost.getByRole('button', { name: 'Lưu cách xử lý' }).click();
  await row(gone).getByText('Đã chấp nhận mất').first().waitFor(); // nhãn trong dòng, không phải tab
  assert.equal(state(gone), 'lost');
  assert.equal(await row(gone).getByRole('button').count(), 0);
  assert.equal(sql(`SELECT count(*) FROM platform.audit_log WHERE tenant_id = ${tenant} AND action = 'repository.file.fixity_accepted_loss'`).trim(), '1');

  // Cài đặt: lỗi từng ô, rồi lưu.
  await page.getByLabel('Trần tốc độ đọc (MB/giây)').fill('0');
  await page.getByRole('button', { name: 'Lưu cài đặt' }).click();
  await page.getByText('Nhập số nguyên từ 1 đến 1000').waitFor();
  await page.getByLabel('Trần tốc độ đọc (MB/giây)').fill('4');
  await page.getByRole('button', { name: 'Lưu cài đặt' }).click();
  await page.getByText('Đã lưu cài đặt.').waitFor();
  assert.equal(sql(`SELECT max_mbps FROM preservation.setting WHERE tenant_id = ${tenant}`).trim(), '4');

  // Rỗng: không còn tệp lệch mã băm (tệp trên đã được ghi cách xử lý nhưng vẫn chờ kiểm lại, nên đổi trạng thái để thử).
  sql(`UPDATE repository.file SET fixity_state = 'ok' WHERE id = '${bad.file}'`);
  await page.goto(`${office}/bao-quan?state=mismatch`);
  await page.getByText('Chưa có tệp nào hỏng', { exact: true }).waitFor();
  await accessible(page, 'quản trị/báo cáo toàn vẹn tệp, rỗng');

  // Điện thoại: không tràn ngang.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${office}/bao-quan`);
  await page.getByRole('heading', { name: 'Tệp có vấn đề' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'bao-quan-dien-thoai');
  await page.context().close();
}
