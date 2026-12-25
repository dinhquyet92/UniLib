// Thống kê và kiểm định (docs/dac-ta/analytics.md) bằng trình duyệt thật: người được cấp vai trò xem bảng điều khiển,
// tải CSV và COUNTER, đổi ngưỡng kiểm định và thấy kết quả đổi theo.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export default async function thongKe({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const [book, item] = [randomUUID(), randomUUID()];
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TK-PT', 'Vũ Phân Tích'), (${tenant}, 'TK-1', 'Đỗ Người Mượn')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'analyst' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TK-PT'`);
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title) VALUES (${tenant}, '${book}', 'textbook', 'Xác suất thống kê')`);
  sql(`INSERT INTO catalog.item (tenant_id, id, instance_id, library_id, barcode)
       SELECT tenant_id, '${item}', '${book}', id, 'TK-001' FROM iam.library WHERE tenant_id = ${tenant} LIMIT 1`);
  sql(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, returned_at, outcome, rule_snapshot)
       SELECT t.tenant_id, t.id, p.id, t.library_id, now() + interval '1 day', now(), 'returned', '{}'
         FROM catalog.item t JOIN iam.person p ON p.tenant_id = t.tenant_id AND p.external_id = 'TK-1', generate_series(1, 7)
        WHERE t.id = '${item}'`);
  sql(`WITH c AS (INSERT INTO course.course (tenant_id, code, title) VALUES (${tenant}, 'TK101', '{"vi":"Xác suất"}') RETURNING tenant_id, id),
            s AS (INSERT INTO course.section (tenant_id, course_id, external_id, term, valid, planned_size)
                  SELECT tenant_id, id, 'TK101-1', 'HK1', daterange(current_date - 5, current_date + 60), 100 FROM c)
       INSERT INTO course.reading_item (tenant_id, course_id, requirement, instance_id, matched_by)
       SELECT tenant_id, id, 'textbook', '${book}', 'librarian' FROM c`);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'analytics', true)`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'TK-PT', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/thong-ke$/);
  const top = page.getByRole('table', { name: 'Tài liệu dùng nhiều' });
  await top.getByRole('row', { name: /Xác suất thống kê 7 0/ }).waitFor();
  await page.getByRole('link', { name: '3 tháng' }).click();
  await page.waitForURL(/months=3$/);
  await page.getByRole('table', { name: 'Lượt dùng theo tháng' }).getByRole('row').nth(3).waitFor();
  assert.equal(await page.getByRole('table', { name: 'Lượt dùng theo tháng' }).getByRole('row').count(), 4);
  await shot(page, 'thong-ke');

  const year = new Date().getFullYear();
  const downloaded = async (name) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
  };
  const counter = await downloaded(`Tải năm ${year}`);
  assert.equal(counter.name, `counter-ir-${year}.tsv`);
  assert.match(counter.text, /^Report_Name\tItem Report\r\nReport_ID\tIR\r\nRelease\t5\.1\r\n/);

  const fits = async (name) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
    await shot(page, name);
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  await fits('thong-ke-dien-thoai');

  await page.getByRole('link', { name: 'Kiểm định' }).click();
  const courses = page.getByRole('table', { name: 'Độ phủ theo học phần' });
  // 100 người học cần 5 bản, kho có 1 bản.
  await courses.getByRole('row', { name: /TK101.*0\/1 đủ.*Chưa đạt/ }).waitFor();
  const csv = await downloaded('Tải CSV theo học phần');
  assert.match(csv.text, /TK101/);
  await page.getByLabel('Bản giáo trình trên 1.000 người học').fill('2000');
  await page.getByRole('button', { name: 'Lưu ngưỡng' }).click();
  await page.getByText('Nhập số nguyên từ 1 đến 1000').waitFor();
  await page.getByLabel('Bản giáo trình trên 1.000 người học').fill('10');
  await page.getByRole('button', { name: 'Lưu ngưỡng' }).click();
  await page.getByText('Đã lưu ngưỡng.').waitFor();
  await courses.getByRole('row', { name: /TK101.*1\/1 đủ.*Đạt/ }).waitFor();
  await shot(page, 'thong-ke-kiem-dinh');
  await fits('thong-ke-kiem-dinh-dien-thoai');
  await page.context().close();
  // Dọn dữ liệu của mình: các bài sau đếm học phần thiếu bản của cả trường.
  for (const statement of [
    `DELETE FROM course.reading_item WHERE course_id IN (SELECT id FROM course.course WHERE tenant_id = ${tenant} AND code = 'TK101')`,
    `DELETE FROM course.section WHERE tenant_id = ${tenant} AND external_id = 'TK101-1'`,
    `DELETE FROM course.course WHERE tenant_id = ${tenant} AND code = 'TK101'`,
    `DELETE FROM circulation.loan WHERE item_id = '${item}'`,
    `DELETE FROM catalog.item WHERE id = '${item}'`,
    `DELETE FROM catalog.instance WHERE id = '${book}'`,
    `DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'analytics'`,
  ]) sql(statement);
  console.log('Thống kê: bảng điều khiển, tải COUNTER và CSV, đổi ngưỡng kiểm định thì kết quả đổi theo');
}
