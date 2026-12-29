// Liên thư viện (docs/dac-ta/ill-nhan-authority.md, mục 4) bằng trình duyệt thật: bạn đọc gửi và huỷ yêu cầu; thủ thư khai đối tác,
// duyệt, nhận, trả; cho thư viện ngoài mượn một cuốn, và báo đúng khi cuốn đó đang được mượn.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import axe from 'axe-core';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function lienThuVien({ open, shot, web, webPort, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'LTV-TT', 'Ngô Liên Thư Viện'), (${tenant}, 'LTV-1', 'Phan Nhờ Mượn')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'ill_librarian' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'LTV-TT'`);
  const instance = randomUUID();
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title) VALUES (${tenant}, '${instance}', 'book', 'Sách cho đối tác mượn')`);
  sql(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
       SELECT ${tenant}, '${instance}', (SELECT id FROM iam.library WHERE tenant_id = ${tenant} ORDER BY code LIMIT 1), code FROM unnest(ARRAY['LTV-A', 'LTV-B']) AS code`);
  sql(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot)
       SELECT i.tenant_id, i.id, p.id, i.library_id, now() + interval '9 days', '{}' FROM catalog.item i, iam.person p
        WHERE i.tenant_id = ${tenant} AND i.barcode = 'LTV-A' AND p.tenant_id = i.tenant_id AND p.external_id = 'LTV-1'`);

  const [portal, office] = [`http://${web}:${webPort}`, `http://${admin}:${adminPort}`];
  const enter = async (code, address) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(address);
    return page;
  };
  const fits = async (page, name) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: tràn ngang trên điện thoại`);
    await shot(page, name);
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  const accessible = async (page, name) => {
    const found = await quet(page, axe.source, name);
    assert.equal(found.length, 0, `Trợ năng, ${name}: ${JSON.stringify(found, null, 1)}`);
  };

  // Cờ tắt: bạn đọc không thấy gì, thủ thư được hướng dẫn.
  const reader = await enter('LTV-1', `${portal}/api/auth/login?ve=/tai-khoan`);
  const mine = reader.getByRole('region', { name: 'Liên thư viện của tôi' });
  await reader.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await mine.count(), 0, 'cờ tắt mà bạn đọc vẫn thấy');
  const staff = await enter('LTV-TT', `${office}/api/auth/login?ve=/lien-thu-vien`);
  await staff.getByText('Trường chưa bật tính năng này').waitFor();
  await staff.getByRole('heading', { name: 'Chưa có yêu cầu liên thư viện' }).waitFor();
  assert.equal(await staff.getByRole('link', { name: 'Tạo yêu cầu' }).count(), 0);
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'ill', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);

  // Bạn đọc gửi hai yêu cầu, huỷ một.
  await reader.goto(`${portal}/tai-khoan`);
  const send = async (title) => {
    await mine.locator('summary').click();
    await mine.getByLabel('Nhan đề').fill(title);
    await mine.getByLabel('Tác giả').fill('Tác giả xa');
    if (title === 'Sách hiếm nơi khác') {
      await accessible(reader, 'cổng/gửi yêu cầu liên thư viện');
      await fits(reader, 'lien-thu-vien-gui-dien-thoai');
    }
    await mine.getByRole('button', { name: 'Gửi yêu cầu', exact: true }).click();
    await mine.getByText('Đã gửi yêu cầu.').waitFor();
  };
  await send('Sách hiếm nơi khác');
  await send('Sách gửi nhầm');
  await mine.getByRole('button', { name: 'Huỷ yêu cầu: Sách gửi nhầm' }).click();
  await mine.getByText('Đã huỷ yêu cầu.').waitFor();
  await shot(reader, 'lien-thu-vien-cua-toi');

  // Đối tác.
  await staff.goto(`${office}/lien-thu-vien/doi-tac`);
  await staff.getByRole('button', { name: 'Thêm đối tác' }).click();
  const partner = staff.getByRole('form', { name: 'Thêm đối tác' });
  await partner.getByLabel('Email').fill('sai');
  await partner.getByRole('button', { name: 'Thêm đối tác' }).click();
  await partner.getByText('Hãy nhập tên thư viện').waitFor();
  await partner.getByText('Địa chỉ email không hợp lệ').waitFor();
  await accessible(staff, 'thủ thư/thêm đối tác liên thư viện');
  await partner.getByLabel('Tên thư viện').fill('Thư viện Tỉnh Bên');
  await partner.getByLabel('Email').fill('ill@tinhben.example');
  await partner.getByRole('button', { name: 'Thêm đối tác' }).click();
  await staff.getByRole('heading', { name: 'Thư viện Tỉnh Bên' }).waitFor();

  // Mượn cho bạn đọc: duyệt, đã gửi, đã nhận, đã trả.
  const press = async (label, fill = async () => {}) => {
    await staff.getByRole('region', { name: 'Việc cần làm' }).getByRole('button', { name: label, exact: true }).click();
    const form = staff.getByRole('form', { name: label });
    await fill(form);
    await form.getByRole('button', { name: /^Xác nhận/ }).click();
    return form;
  };
  await staff.goto(`${office}/lien-thu-vien`);
  await staff.getByRole('link', { name: 'Sách gửi nhầm' }).waitFor();
  await accessible(staff, 'thủ thư/liên thư viện');
  await shot(staff, 'lien-thu-vien-danh-sach');
  await fits(staff, 'lien-thu-vien-danh-sach-dien-thoai');
  await staff.getByRole('link', { name: 'Sách hiếm nơi khác' }).click();
  await staff.getByText('Phan Nhờ Mượn (LTV-1)').waitFor();
  const form = await press('Duyệt');
  await form.getByText('Hãy chọn thư viện đối tác').waitFor();
  await accessible(staff, 'thủ thư/duyệt liên thư viện');
  await form.getByLabel('Thư viện đối tác').selectOption({ label: 'Thư viện Tỉnh Bên' });
  if (await form.getByLabel('Cơ sở xử lý').inputValue() === '') await form.getByLabel('Cơ sở xử lý').selectOption({ index: 1 });
  await shot(staff, 'lien-thu-vien-duyet');
  await form.getByRole('button', { name: /^Xác nhận/ }).click();
  await staff.getByRole('button', { name: 'Đã gửi', exact: true }).waitFor();
  await staff.getByText('Soạn thư').click();
  const letter = await staff.getByLabel('Nội dung').inputValue();
  assert.match(letter, /Kính gửi Thư viện Tỉnh Bên[\s\S]*Sách hiếm nơi khác/);
  assert.doesNotMatch(letter, /Phan Nhờ Mượn|LTV-1/, 'thư gửi ra ngoài có tên bạn đọc');
  await staff.emulateMedia({ media: 'print' });
  await staff.getByRole('heading', { name: /^Phiếu liên thư viện/, includeHidden: true }).waitFor();
  assert.equal(await staff.getByText('Phan Nhờ Mượn').first().isVisible(), false, 'phiếu in có tên bạn đọc');
  await shot(staff, 'lien-thu-vien-phieu');
  await staff.emulateMedia({ media: null });

  // Hai thẻ cùng mở: thẻ cũ bấm sau thì được báo tải lại.
  const stale = await staff.context().newPage();
  await stale.goto(staff.url());
  await press('Đã gửi');
  await staff.getByRole('button', { name: 'Đã nhận', exact: true }).waitFor();
  await stale.getByRole('button', { name: 'Đã gửi', exact: true }).click();
  await stale.getByRole('button', { name: /^Xác nhận/ }).click();
  await stale.getByText('Yêu cầu đã đổi, hãy tải lại trang.').waitFor();
  await stale.close();
  await press('Đã nhận', (box) => box.getByLabel('Hạn trả đối tác').fill('2099-05-20'));
  await staff.getByRole('button', { name: 'Đã trả', exact: true }).waitFor();
  await staff.getByLabel('Số tiền (đồng)').fill('25.000');
  await staff.getByRole('button', { name: 'Lưu phí' }).click();
  await staff.getByText('Đã lưu phí.').waitFor();
  await accessible(staff, 'thủ thư/chi tiết liên thư viện');
  await shot(staff, 'lien-thu-vien-chi-tiet');
  await fits(staff, 'lien-thu-vien-chi-tiet-dien-thoai');
  await reader.goto(`${portal}/tai-khoan`);
  await mine.getByText('Đã tới quầy, mời bạn nhận. Hạn trả: 20/05/2099').waitFor();
  await accessible(reader, 'cổng/liên thư viện của tôi');
  await press('Đã trả');
  await staff.getByRole('region', { name: 'Diễn biến' }).getByText('Đã trả').waitFor();

  // Cho thư viện ngoài mượn: cuốn đang được mượn thì báo, đổi cuốn khác thì được.
  await staff.goto(`${office}/lien-thu-vien/moi?role=lender`);
  await staff.getByLabel('Thư viện muốn mượn').selectOption({ label: 'Thư viện Tỉnh Bên' });
  if (await staff.getByLabel('Cơ sở xử lý').inputValue() === '') await staff.getByLabel('Cơ sở xử lý').selectOption({ index: 1 });
  await staff.getByRole('button', { name: 'Tạo yêu cầu' }).click();
  await staff.getByText('Hãy nhập nhan đề').waitFor();
  await accessible(staff, 'thủ thư/tạo yêu cầu liên thư viện');
  await staff.getByLabel('Nhan đề').fill('Sách cho đối tác mượn');
  await staff.getByRole('button', { name: 'Tạo yêu cầu' }).click();
  const lend = await press('Duyệt', (box) => box.getByLabel('Mã vạch cuốn cho mượn').fill('LTV-A'));
  await lend.getByText('Cuốn này đang được mượn.').waitFor();
  await lend.getByLabel('Mã vạch cuốn cho mượn').fill('LTV-B');
  await lend.getByRole('button', { name: /^Xác nhận/ }).click();
  await press('Đã gửi', (box) => box.getByLabel('Hạn đối tác trả').fill('2099-06-01'));
  await staff.getByRole('button', { name: 'Đã nhận', exact: true }).waitFor();
  assert.match(sql(`SELECT state || ' ' || (SELECT barcode FROM catalog.item WHERE id = item_id) FROM ill.request WHERE role = 'lender' AND tenant_id = ${tenant} AND title = 'Sách cho đối tác mượn'`), /shipped LTV-B/);

  sql(`DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'ill'`);
  for (const page of [reader, staff]) await page.context().close();
  console.log('Liên thư viện: bạn đọc gửi, huỷ; thủ thư duyệt, nhận, trả, cho đối tác mượn; thư và phiếu không có tên bạn đọc');
}
