// Đặt phòng, ghi chú, tủ sách (docs/dac-ta/phong-ghi-chu.md) bằng trình duyệt thật: thủ thư khai phòng, bạn đọc đặt,
// thủ thư huỷ; bạn đọc lưu tài liệu vào tủ, sửa và xoá ghi chú.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function phong({ open, shot, admin, adminPort, web, webPort, slug, sql, idp, staff, recordWithCopies }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'PH-QL', 'Võ Giữ Phòng'), (${tenant}, 'PH-1', 'Mai Đặt Phòng')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'space_manager' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'PH-QL'`);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'rooms', true)`);
  const instance = randomUUID();
  const object = randomUUID();
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at)
       VALUES (${tenant}, '${instance}', 'book', 'Sổ tay ghi chép', 'public', now())`);
  sql(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES (${tenant}, '${object}', '${instance}', 'Toàn văn')`);
  sql(`INSERT INTO engagement.annotation (tenant_id, person_id, digital_object_id, target, body)
       SELECT tenant_id, id, '${object}', '{"page": 7, "quote": "câu đáng nhớ"}', 'xem lại trước khi thi'
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'PH-1'`);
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
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(Date.now() + 86_400_000);
  const portal = `http://${web}:${webPort}`;
  const office = `http://${admin}:${adminPort}`;

  const manager = await enter('PH-QL', `${office}/api/auth/login?ve=/phong/danh-sach`);
  const form = manager.getByRole('form', { name: 'Thêm phòng' });
  await form.getByRole('button', { name: 'Thêm phòng' }).click();
  await form.getByText('Hãy đặt tên phòng, tối đa 100 ký tự').first().waitFor();
  await form.getByLabel('Tên phòng hoặc chỗ ngồi').fill('Phòng nhóm P.201');
  await form.getByLabel('Sức chứa').fill('6');
  await form.getByLabel('Tiện nghi').fill('máy chiếu, bảng trắng');
  await form.getByRole('button', { name: 'Thêm phòng' }).click();
  await manager.getByText('Phòng nhóm P.201,').waitFor();
  await shot(manager, 'phong-khai');

  const reader = await enter('PH-1', `${portal}/api/auth/login?ve=/phong`);
  await reader.getByLabel('Ngày').fill(tomorrow);
  await reader.getByRole('button', { name: 'Xem' }).click();
  await reader.waitForURL(/ngay=/);
  const room = reader.getByRole('form', { name: 'Phòng nhóm P.201' });
  await room.getByLabel('Từ').fill('09:00');
  await room.getByLabel('Đến').fill('10:00');
  await shot(reader, 'phong-dat');
  await room.getByRole('button', { name: 'Đặt' }).click();
  await reader.getByText('Đã đặt chỗ.').waitFor();
  await reader.getByRole('region', { name: 'Phòng đã đặt' }).getByText('Phòng nhóm P.201').waitFor();
  await fits(reader, 'phong-tai-khoan-dien-thoai');

  await manager.goto(`${office}/phong?ngay=${tomorrow}`);
  const line = manager.getByRole('row', { name: /Mai Đặt Phòng/ });
  await line.getByText('09:00–10:00').waitFor();
  await shot(manager, 'phong-luot-dat');
  await line.getByRole('button', { name: 'Huỷ lượt' }).click();
  await line.getByText('Đã huỷ').waitFor();
  await reader.reload();
  await reader.getByText('Bạn chưa đặt phòng nào.').waitFor();

  await reader.goto(`${portal}/vi/tai-lieu/${instance}`);
  await reader.getByRole('button', { name: 'Lưu vào tủ sách' }).click();
  await reader.getByRole('region', { name: 'Tủ sách' }).getByText('Đã lưu trong').waitFor();
  await shot(reader, 'tu-sach-trang-tai-lieu');
  await reader.goto(`${portal}/tai-khoan`);
  const shelves = reader.getByRole('region', { name: 'Tủ sách' });
  await shelves.getByRole('link', { name: 'Sổ tay ghi chép' }).waitFor();
  const notes = reader.getByRole('region', { name: 'Ghi chú của bạn' });
  await notes.getByText('“câu đáng nhớ”').waitFor();
  await notes.getByLabel('Nội dung').fill('đã đọc xong');
  await notes.getByRole('button', { name: /^Lưu ghi chú/ }).click();
  await notes.page().waitForURL(/ghi-chu=luu/);
  assert.equal(await notes.getByLabel('Nội dung').inputValue(), 'đã đọc xong');
  await shot(reader, 'ghi-chu-tu-sach');
  await fits(reader, 'ghi-chu-tu-sach-dien-thoai');
  await shelves.getByRole('button', { name: /^Bỏ Sổ tay/ }).click();
  await reader.getByRole('region', { name: 'Tủ sách' }).getByText('Tủ sách của tôi (0)').waitFor();
  await notes.getByRole('button', { name: /^Xoá ghi chú/ }).click();
  await reader.getByText('Bạn chưa có ghi chú nào.').waitFor();
  // Ghi chú ngay trong trình đọc: mở lại biểu ghi có PDF của trọn luồng, xong thì gỡ như cũ.
  await staff.goto(`${office}/bien-muc/${recordWithCopies}`);
  await staff.getByRole('button', { name: /công bố/i }).click();
  await staff.getByRole('button', { name: 'Gỡ khỏi cổng' }).waitFor();
  const pdf = sql(`SELECT id FROM repository.digital_object WHERE instance_id = '${recordWithCopies}' ORDER BY id LIMIT 1`).trim();
  await reader.goto(`${portal}/vi/doc/${pdf}`);
  await reader.locator('.page .textLayer span').first().waitFor();
  await reader.getByRole('button', { name: 'Ghi chú' }).click();
  const panel = reader.getByRole('navigation', { name: 'Ghi chú' });
  await panel.getByText('Tài liệu này chưa có ghi chú.').waitFor();
  const quoted = await reader.locator('.page .textLayer span').first().evaluate((span) => {
    window.getSelection().selectAllChildren(span);
    return span.textContent.replace(/\s+/g, ' ').trim();
  });
  await panel.getByText(`“${quoted}”`).waitFor();
  await panel.getByLabel(/Ghi chú cho trang/).fill('ghi ngay khi đọc');
  await panel.getByRole('button', { name: 'Lưu ghi chú' }).click();
  await panel.getByText('Đã lưu ghi chú.').waitFor();
  await panel.getByText('ghi ngay khi đọc').waitFor();
  await shot(reader, 'ghi-chu-trinh-doc');
  await fits(reader, 'ghi-chu-trinh-doc-dien-thoai');
  await panel.getByRole('button', { name: /^Xoá ghi chú trang/ }).click();
  await panel.getByText('Tài liệu này chưa có ghi chú.').waitFor();
  staff.once('dialog', (dialog) => dialog.accept());
  await staff.getByRole('button', { name: 'Gỡ khỏi cổng' }).click();
  await staff.getByRole('button', { name: /công bố/i }).waitFor();
  for (const page of [manager, reader]) await page.context().close();
  console.log('Phòng, ghi chú, tủ sách: khai phòng, đặt, thủ thư huỷ, lưu tài liệu vào tủ, sửa và xoá ghi chú, ghi chú trong trình đọc');
}
