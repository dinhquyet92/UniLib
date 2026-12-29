// Thống kê lượt tải (docs/dac-ta/bao-quan-thong-ke.md, mục 4) bằng trình duyệt thật: cờ tắt, chưa có số liệu, có số liệu, đổi nhóm,
// tải báo cáo COUNTER 5.1.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export default async function luotTai({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const [thesis, book] = [randomUUID(), randomUUID()];
  const clean = `DELETE FROM analytics.item_usage_daily WHERE tenant_id = ${tenant}`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'LT-PT', 'Trần Thống Kê')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'analyst' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'LT-PT'`);
  sql(clean); // các bài trước có thể đã xem, đọc tài liệu và worker đã gom

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'LT-PT', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/thong-ke/luot-tai`);
  await page.waitForURL(/\/thong-ke\/luot-tai/);
  await page.getByText('Tính năng Thống kê đang tắt.').waitFor();

  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'analytics', true)`);
  await page.reload();
  await page.getByRole('heading', { name: /^Chưa có số liệu/ }).waitFor();
  await shot(page, 'luot-tai-rong');

  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at)
       VALUES (${tenant}, '${thesis}', 'thesis', 'Luận văn được tải nhiều', 'public', now()), (${tenant}, '${book}', 'book', 'Sách ít người đọc', 'public', now())`);
  sql(`INSERT INTO analytics.item_usage_daily SELECT ${tenant}, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, v.*
         FROM (VALUES ('${thesis}'::uuid, 1240, 900, 310, 250), ('${book}'::uuid, 3, 3, 2, 2)) v`);
  await page.reload();
  await page.getByRole('table', { name: 'Tài liệu được đọc, tải nhiều nhất' }).getByRole('row', { name: /Luận văn được tải nhiều 310 250 1\.240 900/ }).waitFor();
  assert.equal(await page.getByRole('cell', { name: 'Sách ít người đọc' }).count(), 0);
  await shot(page, 'luot-tai');

  await page.getByRole('link', { name: 'Theo loại tài liệu' }).click();
  // Sách có dưới 5 lượt nên cả hai nhóm cùng bị ẩn, để không trừ ra được từ tổng.
  await page.getByRole('table', { name: 'Lượt dùng theo loại tài liệu' }).getByRole('row', { name: /^Sách ẩn/ }).waitFor();

  const downloaded = async (name) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
  };
  const tsv = await downloaded('Tải IR TSV');
  assert.match(tsv.name, /^counter-ir-\d{4}-01-\d{4}-\d\d\.tsv$/);
  assert.match(tsv.text, /^Report_Name\tItem Report\r\n[^]*Luận văn được tải nhiều\t[^\r]*\tTotal_Item_Requests\t310\t/);
  const json = JSON.parse((await downloaded('Tải PR JSON')).text);
  assert.equal(json.Report_Header.Report_ID, 'PR');
  await page.getByLabel('Năm', { exact: true }).selectOption({ index: 1 });
  const lastYear = await downloaded('Tải DR TSV');
  assert.match(lastYear.name, /^counter-dr-(\d{4})-01-\1-12\.tsv$/);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'luot-tai-dien-thoai');
  await page.context().close();
  for (const statement of [clean, `DELETE FROM catalog.instance WHERE id IN ('${thesis}', '${book}')`, `DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'analytics'`]) sql(statement);
  console.log('Lượt tải: cờ tắt, rỗng, số liệu, ẩn nhóm nhỏ, tải báo cáo COUNTER');
}
