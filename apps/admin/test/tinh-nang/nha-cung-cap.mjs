// Nhà cung cấp, quỹ, hoá đơn (docs/dac-ta/serials-bo-sung.md, mục 4.2) bằng trình duyệt thật: thêm nhà cung cấp, mở năm,
// chia quỹ, gán quỹ cho đề nghị đã nhận, gắn đơn và xuất CSV, một người nhập hoá đơn, người khác duyệt và ghi thanh toán.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import axe from 'axe-core';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function nhaCungCap({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const insert = (text) => sql(`${text} RETURNING id`).trim().split('\n')[0];
  const people = ['NCC-1', 'NCC-2'].map((code, i) => {
    const id = insert(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, '${code}', '${i ? 'Lê Duyệt Đơn' : 'Mai Nhập Đơn'}')`);
    sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES (${tenant}, '${id}', 'acquisitions')`);
    return id;
  });
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'acquisitions', true)
       ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  // Một đơn đã nhận đủ: phần đề nghị, duyệt, đặt, nhận đã thử ở bo-sung.mjs.
  sql(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES (${tenant}, 'NCC-K', '{"vi":"Khoa Thử Hoá Đơn"}')`);
  const order = insert(`INSERT INTO acquisition.purchase_order (tenant_id, vendor, created_by) VALUES (${tenant}, 'Nhà sách gõ tay', '${people[0]}')`);
  const request = insert(`INSERT INTO acquisition.request (tenant_id, unit_code, title, quantity, unit_price, status, year, decided_at, order_id, created_by)
    VALUES (${tenant}, 'NCC-K', 'Sách thử lập hoá đơn', 2, 100000, 'received', 2026, now(), '${order}', '${people[0]}')`);
  sql(`INSERT INTO acquisition.receipt (tenant_id, request_id, quantity, unit_price, received_by) VALUES (${tenant}, '${request}', 2, 90000, '${people[0]}')`);

  const base = `http://${admin}:${adminPort}`;
  const signIn = async (code) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(`${base}/api/auth/login?ve=/nha-cung-cap`);
    await page.getByRole('heading', { level: 1, name: 'Nhà cung cấp' }).waitFor();
    return page;
  };
  const page = await signIn('NCC-1');
  const add = page.getByRole('region', { name: 'Thêm nhà cung cấp' });
  await add.getByLabel('Mã', { exact: true }).fill('mã sai');
  await add.getByRole('button', { name: 'Thêm nhà cung cấp' }).click();
  await add.getByText('Hãy nhập tên nhà cung cấp').waitFor();
  await add.getByLabel('Mã', { exact: true }).fill('NCC-THU');
  await add.getByLabel('Tên nhà cung cấp').fill('Công ty Sách Thử');
  await add.getByRole('button', { name: 'Thêm nhà cung cấp' }).click();
  await page.getByRole('link', { name: 'Công ty Sách Thử' }).waitFor();
  await shot(page, 'nha-cung-cap');

  const go = (name) => page.getByRole('navigation', { name: 'Phần' }).getByRole('link', { name }).click();
  await go('Hoá đơn');
  await page.getByRole('link', { name: 'Mở năm tài chính' }).click(); // chưa có năm thì dẫn tới chỗ mở năm
  const years = page.getByRole('region', { name: /^Năm tài chính/ });
  await years.getByLabel('Khai năm tài chính mới').fill('2026');
  await years.getByRole('button', { name: 'Khai năm' }).click();
  await years.getByRole('button', { name: 'Mở năm', exact: true }).click();
  await years.getByRole('button', { name: 'Đóng năm' }).waitFor();

  const fund = async (code, name, allocated, parent) => {
    const form = page.getByRole('region', { name: 'Thêm quỹ' });
    await form.getByLabel('Mã quỹ').fill(code);
    await form.getByLabel('Tên quỹ').fill(name);
    await form.getByLabel('Phân bổ (đồng)').fill(allocated);
    if (parent) await form.getByLabel('Thuộc quỹ').selectOption({ label: parent });
    await form.getByRole('button', { name: 'Thêm quỹ' }).click();
    return form;
  };
  await fund('CHUNG', 'Quỹ chung', '1.000.000');
  const row = (name) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name }) });
  await row(/Quỹ chung/).waitFor();
  const form = await fund('SACH', 'Quỹ sách', '1.500.000', 'CHUNG, Quỹ chung');
  await form.getByText('Vượt quỹ cha CHUNG', { exact: false }).waitFor();
  await fund('SACH', 'Quỹ sách', '500.000', 'CHUNG, Quỹ chung');
  await row(/Quỹ sách/).waitFor();
  await page.getByLabel('Quỹ cho Sách thử lập hoá đơn').selectOption({ label: 'SACH, Quỹ sách (còn 500.000 đ)' });
  await page.getByRole('listitem').filter({ hasText: 'Sách thử lập hoá đơn' }).getByRole('button', { name: 'Gán quỹ' }).click();
  await row(/Quỹ sách/).getByRole('cell', { name: '320.000 đ' }).waitFor(); // trừ giá đã nhận 180.000
  await shot(page, 'quy');

  await go('Đơn đặt');
  const ordered = page.getByRole('listitem').filter({ hasText: 'Nhà sách gõ tay' });
  await ordered.getByLabel('Nhà cung cấp của đơn').selectOption({ label: 'Công ty Sách Thử (NCC-THU)' });
  await ordered.getByRole('button', { name: 'Lưu', exact: true }).click();
  await ordered.getByRole('heading', { name: /Công ty Sách Thử$/ }).waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), ordered.getByRole('link', { name: 'Xuất tệp CSV' }).click()]);
  const csv = await readFile(await download.path(), 'utf8');
  assert.match(csv, /"NCC-THU","Công ty Sách Thử","1","","Sách thử lập hoá đơn"/);
  const [paper] = await Promise.all([page.context().waitForEvent('page'), ordered.getByRole('link', { name: 'In', exact: true }).click()]);
  await paper.getByRole('heading', { name: 'Đơn đặt sách' }).waitFor();
  await shot(paper, 'don-dat-in');
  await paper.close();
  assert.equal(sql(`SELECT string_agg(format, ',' ORDER BY exported_at) FROM acquisition.order_dispatch WHERE order_id = '${order}'`).trim(), 'csv,html');

  await go('Hoá đơn');
  await page.getByRole('link', { name: 'Nhập hoá đơn' }).first().click();
  await page.getByLabel('Nhà cung cấp', { exact: true }).selectOption({ label: 'Công ty Sách Thử (NCC-THU)' });
  await page.getByLabel('Số hoá đơn').fill('HD-THU-1');
  await page.getByLabel('Ngày hoá đơn').fill('2026-06-01');
  await page.getByLabel('Tổng tiền trên hoá đơn (đồng)').fill('250.000');
  await page.getByLabel('Vận chuyển, thuế (đồng)').fill('10.000');
  await page.getByLabel('Thêm dòng từ').selectOption({ label: 'Sách thử lập hoá đơn (2 bản)' });
  await page.getByRole('button', { name: 'Thêm dòng' }).click();
  const line = page.getByRole('group', { name: /^Dòng 1/ });
  await line.getByLabel('Đơn giá (đồng)').fill('110.000');
  await page.getByText('Còn lại phải chia: 20.000 đ', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Lưu hoá đơn' }).click();
  await page.waitForURL(/\/hoa-don\/[0-9a-f-]{36}$/);
  await page.getByText('Bạn là người nhập hoá đơn này nên cần người khác duyệt.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Duyệt', exact: true }).isDisabled(), true);

  const chief = await signIn('NCC-2');
  await chief.goto(page.url());
  await chief.getByText('Chưa chia hết số tiền vào các dòng nên chưa duyệt được.').waitFor();
  assert.equal(await chief.getByRole('button', { name: 'Duyệt', exact: true }).isDisabled(), true);

  await page.getByLabel('Tổng tiền trên hoá đơn (đồng)').fill('230.000');
  await page.getByText('Còn lại phải chia: 0 đ', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Lưu hoá đơn' }).click();
  await page.getByText('Đã lưu hoá đơn.').waitFor();
  await shot(page, 'hoa-don');
  // Còn hoá đơn chưa duyệt thì không đóng được năm, và chỉ ra hoá đơn nào.
  await page.goto(`${base}/nha-cung-cap/quy`);
  page.once('dialog', (dialog) => dialog.accept());
  await years.getByRole('button', { name: 'Đóng năm' }).click();
  await years.getByRole('link', { name: 'HD-THU-1, Công ty Sách Thử' }).waitFor();

  await chief.reload();
  await chief.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await chief.getByLabel('Ngày thanh toán').fill('2026-06-15');
  await chief.getByRole('button', { name: 'Thanh toán' }).click();
  await chief.getByText('Hãy nhập số chứng từ').waitFor();
  await chief.getByLabel('Số chứng từ').fill('UNC-9');
  await chief.getByRole('button', { name: 'Thanh toán' }).click();
  await chief.getByText('15/06/2026, chứng từ UNC-9, Lê Duyệt Đơn ghi').waitFor();
  await shot(chief, 'hoa-don-da-tra');

  await page.goto(`${base}/nha-cung-cap/quy`);
  await row(/Quỹ sách/).getByRole('cell', { name: '280.000 đ' }).waitFor(); // hoá đơn 220.000 thay cho giá nhận 180.000
  await years.getByRole('button', { name: 'Sao cấu trúc sang năm sau' }).click();
  await page.getByRole('link', { name: '2027 (chưa mở)' }).click();
  await row(/Quỹ sách/).getByRole('cell', { name: '500.000 đ' }).first().waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  const paid = new URL(chief.url()).pathname;
  for (const path of ['/nha-cung-cap', '/nha-cung-cap/quy?nam=2026', '/nha-cung-cap/hoa-don', '/nha-cung-cap/hoa-don/moi', paid, '/nha-cung-cap/don-dat']) {
    await page.goto(base + path);
    const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.scroll')).slice(0, 8).map((e) => e.outerHTML.slice(0, 120)));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${path} tràn ngang trên điện thoại: ${wide.join(' ')}`);
    // tro-nang.mjs chỉ quét trang ở menu; các thẻ con quét ở đây.
    const faults = await quet(page, axe.source, path);
    assert.equal(faults.length, 0, `Trợ năng ${path}: ${faults.map(({ rule, html }) => `${rule} ${html}`).join('\n')}`);
  }
  sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'acquisitions'`);
  await page.goto(`${base}/nha-cung-cap`);
  await page.getByText('Tính năng chưa bật', { exact: false }).waitFor();
  await page.context().close();
  await chief.context().close();
  console.log('Nhà cung cấp: chia và gán quỹ, xuất đơn, người khác duyệt và ghi thanh toán hoá đơn, sao quỹ sang năm sau');
}
