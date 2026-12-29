// Sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5 và 4) bằng trình duyệt thật: cờ tắt, người phụ trách một cơ sở
// bị từ chối, biên mục viên toàn trường chọn, xem trước, gõ số để áp dụng, việc nền chạy, rồi hoàn tác. Cần worker đang chạy.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import axe from 'axe-core';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function suaHangLoat({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const office = `http://${admin}:${adminPort}`;
  const path = '/bien-muc/hang-loat';
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'SHL-ALL', 'Trần Biên Mục Toàn Trường'), (${tenant}, 'SHL-CS', 'Lê Biên Mục Một Cơ Sở')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'cataloger' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'SHL-ALL'`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id)
       SELECT p.tenant_id, p.id, 'cataloger', (SELECT id FROM iam.library WHERE tenant_id = p.tenant_id ORDER BY code LIMIT 1)
         FROM iam.person p WHERE p.tenant_id = ${tenant} AND p.external_id = 'SHL-CS'`);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [n, id] of ids.entries()) {
    sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, language, visibility, first_public_at)
         VALUES (${tenant}, '${id}', 'book', 'Sách sửa hàng loạt ${n + 1}', 'vi', 'public', now())`);
  }
  const language = () => sql(`SELECT string_agg(language, ',' ORDER BY title) FROM catalog.instance WHERE id IN (${ids.map((id) => `'${id}'`).join(',')})`).trim();
  const enter = async (code) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(`${office}/api/auth/login?ve=${encodeURIComponent(path)}`);
    return page;
  };
  const accessible = async (page, name) => {
    const found = await quet(page, axe.source, name);
    assert.equal(found.length, 0, `Trợ năng, ${name}: ${JSON.stringify(found, null, 1)}`);
  };

  // Người phụ trách một cơ sở thấy lý do, không thấy biểu mẫu.
  const branch = await enter('SHL-CS');
  await branch.getByText('Chỉ biên mục viên toàn trường mới sửa hàng loạt được').waitFor();
  assert.equal(await branch.getByRole('button', { name: 'Xem trước' }).count(), 0);
  await branch.context().close();

  // Cờ tắt: một dòng nói tính năng đang tắt.
  const page = await enter('SHL-ALL');
  await page.getByText('Tính năng sửa metadata hàng loạt đang tắt').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Xem trước' }).count(), 0);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'bulk_edit', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);

  // Chọn bằng danh sách mã, đặt ngôn ngữ, xem trước.
  await page.goto(`${office}${path}`);
  await page.getByRole('heading', { name: 'Sửa metadata hàng loạt', level: 1 }).waitFor();
  await page.getByText('Chưa có lượt sửa nào').waitFor();
  await accessible(page, 'quản trị/sửa hàng loạt/chọn');
  await shot(page, 'sua-hang-loat-chon');
  await page.getByLabel('Dán danh sách mã').check();
  await page.getByLabel('Mã biểu ghi, ISBN, DOI hoặc handle').fill(`${ids.join('\n')}\nkhong-co-ma`);
  await page.getByLabel('Ngôn ngữ', { exact: true }).selectOption({ label: 'Tiếng Anh' });
  await page.getByRole('button', { name: 'Xem trước' }).click();
  await page.getByRole('heading', { name: /^Lượt sửa ngày/ }).waitFor();
  await page.getByText('Sẽ sửa', { exact: true }).waitFor();
  await page.getByText('1 mã không khớp').waitFor();
  assert.equal(language(), 'vi,vi,vi', 'xem trước không được ghi gì');
  const apply = page.getByRole('button', { name: 'Áp dụng cho 3 biểu ghi' });
  assert.equal(await apply.isDisabled(), true, 'chưa gõ số mà đã áp dụng được');
  await accessible(page, 'quản trị/sửa hàng loạt/xem trước');
  await shot(page, 'sua-hang-loat-xem-truoc');

  // Gõ sai số vẫn chưa áp dụng được; gõ đúng thì chạy nền tới khi xong.
  await page.getByLabel(/^Gõ số biểu ghi sẽ sửa/).fill('2');
  assert.equal(await apply.isDisabled(), true);
  await page.getByLabel(/^Gõ số biểu ghi sẽ sửa/).fill('3');
  await apply.click();
  await page.getByText('Đã sửa', { exact: true }).waitFor({ timeout: 90_000 });
  assert.equal(language(), 'en,en,en');
  assert.equal(sql(`SELECT count(*) FROM platform.audit_log WHERE tenant_id = ${tenant} AND action = 'bulk.edit.applied'`).trim(), '1');
  await accessible(page, 'quản trị/sửa hàng loạt/kết quả');
  await shot(page, 'sua-hang-loat-ket-qua');

  // Hoàn tác.
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Hoàn tác lượt này' }).click();
  await page.getByText('Đã hoàn tác', { exact: true }).first().waitFor({ timeout: 90_000 });
  assert.equal(language(), 'vi,vi,vi');

  // Danh sách các lượt.
  await page.goto(`${office}${path}`);
  await page.getByRole('link', { name: /\d/ }).first().waitFor();
  await page.getByText('Đã hoàn tác', { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await page.context().close();
  console.log('Sửa metadata hàng loạt: cờ tắt và một cơ sở bị chặn; chọn, xem trước không ghi, gõ số, áp dụng nền, hoàn tác');
}
