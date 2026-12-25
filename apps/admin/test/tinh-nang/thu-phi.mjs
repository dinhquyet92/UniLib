// Thu phí bằng chuyển khoản (docs/dac-ta/payment.md) bằng trình duyệt thật: quản trị trường khai tài khoản, bạn đọc đang nợ
// thấy mã VietQR, thu ngân tải sao kê, xem trước rồi ghi, xử lý khoản không có mã, bạn đọc thấy hết nợ.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function thuPhi({ open, shot, admin, adminPort, web, webPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'TP-QT', 'Lê Quản Trị Phí'), (${tenant}, 'TP-TN', 'Hồ Thu Ngân'), (${tenant}, 'TP-1', 'Đinh Bạn Đọc Nợ'), (${tenant}, 'TP-2', 'Phan Quên Mã')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, CASE external_id WHEN 'TP-QT' THEN 'tenant_admin' ELSE 'cashier' END
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('TP-QT', 'TP-TN')`);
  sql(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount)
       SELECT tenant_id, id, 'fine', CASE external_id WHEN 'TP-1' THEN 30000 ELSE 12000 END
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('TP-1', 'TP-2')`);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'online_payment', true)`);
  const enter = async (code, address) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(address);
    return page;
  };
  const fits = async (page, name) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
    await shot(page, name);
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  const adminUrl = (path) => `http://${admin}:${adminPort}/api/auth/login?ve=${path}`;

  const manager = await enter('TP-QT', adminUrl('/thu-phi/tai-khoan'));
  await manager.getByRole('button', { name: 'Lưu tài khoản' }).click();
  await manager.getByText('Số tài khoản gồm 4 đến 19 chữ số hoặc chữ cái').first().waitFor();
  await manager.getByLabel('Mã ngân hàng (BIN)').fill('970416');
  assert.equal(await manager.getByLabel('Tên ngân hàng').inputValue(), 'ACB');
  await manager.getByLabel('Số tài khoản').fill('257678859');
  await manager.getByLabel('Tên chủ tài khoản').fill('Thư viện Trường mẫu');
  await manager.getByRole('button', { name: 'Lưu tài khoản' }).click();
  await manager.getByText('Đã lưu tài khoản nhận tiền.').waitFor();
  await shot(manager, 'thu-phi-tai-khoan');

  const reader = await enter('TP-1', `http://${web}:${webPort}/api/auth/login?ve=/tai-khoan`);
  const pay = reader.getByRole('region', { name: 'Nộp phí bằng chuyển khoản' });
  await pay.getByRole('img', { name: 'Mã VietQR để nộp phí' }).waitFor();
  await pay.getByText('30.000 đ').waitFor();
  const code = (await pay.locator('dd').last().textContent()).trim();
  assert.match(code, /^TV[2-9A-Z]{8}$/);
  // Mục Phí của phần mượn trả dẫn tới mã QR.
  assert.equal(await reader.getByRole('link', { name: 'Nộp bằng chuyển khoản' }).getAttribute('href'), '#nop-phi');
  await shot(reader, 'thu-phi-ban-doc');
  await fits(reader, 'thu-phi-ban-doc-dien-thoai');

  const cashier = await enter('TP-TN', adminUrl('/'));
  await cashier.waitForURL(/\/thu-phi$/);
  const statement = [
    'SAO KÊ TÀI KHOẢN', '', 'Ngày giao dịch,Số bút toán,Ghi có,Nội dung',
    `05/10/2026,FT-1,"35,000",CT ${code.toLowerCase()} nop phi`, '05/10/2026,FT-2,"12,000",em nop phi thu vien', '05/10/2026,FT-3,,rut tien',
  ].join('\n');
  const upload = cashier.getByRole('region', { name: 'Tải sao kê' });
  await upload.getByLabel('Tệp sao kê (CSV)').setInputFiles({ name: 'sao-ke.csv', mimeType: 'text/csv', buffer: Buffer.from(statement) });
  await upload.getByRole('button', { name: 'Xem trước' }).click();
  await upload.getByText('Xem trước, chưa ghi gì: 1 khoản khớp, 1 chờ xử lý, 0 đã có.', { exact: false }).waitFor();
  await upload.getByText('Sẽ ghi 30.000 đ cho Đinh Bạn Đọc Nợ (TP-1), thừa 5.000 đ').waitFor();
  assert.equal(sql(`SELECT count(*) FROM payment.transaction WHERE tenant_id = ${tenant}`).trim(), '0');
  await upload.getByRole('button', { name: 'Ghi 2 khoản' }).click();
  await upload.getByText('Đã ghi xong: 1 khoản khớp, 1 chờ xử lý', { exact: false }).waitFor();

  const waiting = cashier.getByRole('listitem', { name: 'Khoản FT-2' });
  await waiting.getByText('Nội dung không có mã nộp phí').waitFor();
  await shot(cashier, 'thu-phi-doi-soat');
  await waiting.getByLabel('Mã sinh viên, cán bộ').fill('TP-2');
  await waiting.getByRole('button', { name: 'Ghi cho người này' }).click();
  await cashier.getByText('Không có khoản nào đang chờ.').waitFor();
  const excess = cashier.getByRole('region', { name: /^Tiền thừa/ }).getByRole('listitem', { name: 'Khoản FT-1' });
  await excess.getByLabel('Đã xử lý thế nào').fill('Hoàn tại quầy');
  await excess.getByRole('button', { name: 'Ghi nhận' }).click();
  await cashier.getByText('Tiền thừa: Hoàn tại quầy', { exact: false }).waitFor();
  await fits(cashier, 'thu-phi-doi-soat-dien-thoai');

  await reader.reload();
  await reader.getByText('Bạn không nợ thư viện khoản nào.').waitFor();
  assert.equal(await pay.count(), 0);
  assert.equal(sql(`SELECT coalesce(sum(amount), 0) FROM circulation.ledger WHERE tenant_id = ${tenant}
                      AND person_id IN (SELECT id FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('TP-1', 'TP-2'))`).trim(), '0');
  for (const page of [manager, reader, cashier]) await page.context().close();
  console.log('Thu phí: khai tài khoản, bạn đọc thấy VietQR, xem trước và ghi sao kê, gán khoản thiếu mã, ghi nhận tiền thừa, hết nợ');
}
