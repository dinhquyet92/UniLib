// Tiện ích tìm kiếm và nhập liệu (docs/17) bằng trình duyệt thật: quản trị trường sửa danh mục khoa và nhận diện,
// biên mục viên tạo bộ sưu tập, nhập bảng tính kèm ZIP hai PDF; bạn đọc dùng gợi ý khi gõ, lọc theo khoa, chép trích dẫn.
// Bảng bản in trên điện thoại không phải kéo ngang. Do tron-luong.mjs gọi, dùng chung trình duyệt và hai ứng dụng đang chạy.
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeBook } from '../../../web/test/doc-online.mjs';

/** ZIP nén deflate như công cụ nén của máy tính. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export default async function tienIch({ browser, open, staff, shot, sql, slug, web, webPort, admin, adminPort, secrets, recordWithCopies }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  // Thủ thư được trường cấp thêm vai trò quản trị trường.
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, person_id, 'tenant_admin' FROM iam.role_grant WHERE role = 'cataloger' AND tenant_id = ${tenant} LIMIT 1`);
  const base = `http://${admin}:${adminPort}`;
  await staff.setViewportSize({ width: 1280, height: 900 }); // bài trước để cỡ điện thoại

  // Danh mục khoa
  await staff.goto(`${base}/cau-hinh/khoa`);
  await staff.getByLabel('Mã khoa').fill('CNTT');
  await staff.getByLabel('Tên tiếng Việt').fill('Khoa Công nghệ thông tin');
  await staff.getByRole('button', { name: 'Thêm khoa' }).click();
  await staff.getByText('Đã thêm khoa CNTT.').waitFor();
  await staff.getByLabel('Mã khoa').fill('CNTT');
  await staff.getByLabel('Tên tiếng Việt').fill('Lặp lại');
  await staff.getByRole('button', { name: 'Thêm khoa' }).click();
  await staff.getByText('Đã có khoa mang mã “CNTT”').waitFor();
  await staff.getByLabel('Mã khoa').fill('KT');
  await staff.getByLabel('Tên tiếng Việt').fill('Khoa Kinh tế');
  await staff.getByRole('button', { name: 'Thêm khoa' }).click();
  await staff.getByText('Đã thêm khoa KT.').waitFor();
  await shot(staff, 'tien-ich-khoa');
  console.log('Tiện ích: quản trị trường thêm khoa, trùng mã thì được báo');

  // Nhận diện: màu kém tương phản không công bố được; đổi màu rồi công bố thì cổng đổi theo; dùng lại bản cũ.
  await staff.goto(`${base}/cau-hinh/nhan-dien`);
  const primary = staff.getByRole('textbox', { name: 'Màu chính', exact: true });
  await primary.fill('#ffcc00');
  await staff.getByText(/Chữ trắng trên màu chính: 1,\d : 1, cần từ 4,5 : 1 để công bố/).waitFor();
  await staff.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await staff.getByText('Đã lưu bản nháp.', { exact: false }).waitFor();
  assert.equal(await staff.getByRole('button', { name: 'Công bố' }).isDisabled(), true);
  await primary.fill('#1f4e79');
  await staff.getByLabel('Tên thư viện (tiếng Việt)').fill('Thư viện số Trường thử');
  await staff.getByRole('radio', { name: 'Không chân, hiện đại' }).check();
  await staff.getByText(/Chữ trắng trên màu chính: [\d,]+ : 1, đạt/).waitFor();
  assert.equal(await staff.locator('.brand-preview .p-top').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(31, 78, 121)');
  await staff.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await staff.getByText('Đã lưu bản nháp.', { exact: false }).waitFor();
  // Logo SVG: worker quét, vẽ lại thành PNG, gắn vào bản nháp.
  await staff.getByLabel('Tải logo').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="96" fill="#1f4e79"/></svg>') });
  await staff.getByRole('img', { name: 'Logo đang chọn' }).waitFor({ timeout: 60_000 });
  await shot(staff, 'tien-ich-nhan-dien');
  await staff.getByRole('button', { name: 'Công bố' }).click();
  await staff.getByText('Đã công bố.', { exact: false }).waitFor();
  const reader = await open();
  await reader.goto(`http://${web}:${webPort}/`);
  assert.equal(await reader.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()), '#1f4e79');
  await reader.getByText('Thư viện số Trường thử').first().waitFor();
  assert.ok(await reader.locator('header img[src^="/nhan-dien/"]').evaluate((img) => img.complete && img.naturalWidth > 0), 'logo không tải được ở cổng');
  staff.once('dialog', (dialog) => dialog.accept());
  await staff.getByRole('button', { name: 'Dùng lại bản 1' }).click();
  await staff.getByText('Đã dùng lại bản 1.').waitFor();
  await reader.reload();
  assert.equal(await reader.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()), '#6b1426');
  console.log('Tiện ích: nhận diện lưu nháp, chặn màu kém tương phản, công bố thì cổng đổi ngay, dùng lại được bản cũ');

  // Bộ sưu tập
  await staff.goto(`${base}/bien-muc/bo-suu-tap`);
  await staff.getByLabel('Tên tiếng Việt').fill('Giáo trình CNTT');
  await staff.getByLabel('Mã').fill('gt-cntt');
  await staff.getByRole('button', { name: 'Tạo bộ sưu tập' }).click();
  await staff.getByText('Đã tạo bộ “Giáo trình CNTT”.').waitFor();
  await staff.getByLabel('Tên tiếng Việt').fill('Giáo trình lập trình');
  await staff.getByLabel('Mã').fill('gt-lap-trinh');
  await staff.getByLabel('Nằm trong bộ').selectOption({ label: 'Giáo trình CNTT' });
  await staff.getByRole('button', { name: 'Tạo bộ sưu tập' }).click();
  await staff.getByText('Đã tạo bộ “Giáo trình lập trình”.').waitFor();
  assert.equal(await staff.getByRole('heading', { name: 'Giáo trình lập trình', exact: true }).locator('xpath=ancestor::li').evaluate((li) => li.style.paddingLeft), '28px');
  await shot(staff, 'tien-ich-bo-suu-tap');
  console.log('Tiện ích: tạo bộ sưu tập và bộ con');

  // Nhập bảng tính kèm ZIP hai PDF
  const pdf = await makeBook(browser);
  const sheet = join(secrets, 'nhap-thu.csv');
  const archive = join(secrets, 'nhap-thu.zip');
  writeFileSync(sheet, '\ufeffNhan đề;Loại;Tác giả;Năm;Khoa;Bộ sưu tập;Tệp\n'
    + 'Giáo trình Lập trình Python;giáo trình;Nguyễn, Văn An;2024;CNTT;gt-lap-trinh;python.pdf\n'
    + 'Giáo trình Cấu trúc dữ liệu;giáo trình;Trần Thị Bình;2023;Khoa Công nghệ thông tin;gt-cntt;2024/ctdl.pdf\n'
    + 'Sai khoa;sách;;2020;LS;;\n');
  writeFileSync(archive, zip([{ name: 'python.pdf', data: pdf }, { name: '2024/ctdl.pdf', data: pdf }, { name: 'thua.pdf', data: pdf }]));
  await staff.goto(`${base}/bien-muc/nhap-bang-tinh`);
  await staff.getByLabel('Bảng tính').setInputFiles(sheet);
  await staff.getByLabel('Tệp ZIP chứa các PDF (không bắt buộc)').setInputFiles(archive);
  await staff.getByRole('button', { name: 'Xem trước' }).click();
  await staff.getByRole('heading', { name: 'Xem trước 3 dòng' }).waitFor();
  await staff.getByText('khoa: không có khoa “LS” trong danh mục').waitFor();
  await staff.getByText('Tệp trong ZIP mà không dòng nào dùng: thua.pdf.').waitFor();
  await staff.getByText(/Tệp 2024\/ctdl\.pdf, [\d,]+ MB/).waitFor();
  await shot(staff, 'tien-ich-nhap-xem-truoc');
  await staff.getByRole('button', { name: 'Nhập 2 dòng đã chọn' }).click();
  await staff.getByRole('heading', { name: 'Tệp PDF: 2 đã gửi, 0 lỗi, 0 bỏ qua' }).waitFor({ timeout: 60_000 });
  await shot(staff, 'tien-ich-nhap-xong');
  const imported = () => sql(`SELECT count(*) FROM repository.file f JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
    JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id) WHERE i.tenant_id = ${tenant} AND i.title LIKE 'Giáo trình %' AND f.scan_status = 'clean'`).trim();
  for (let i = 0; imported() !== '2'; i++) {
    assert.ok(i < 120, 'hai PDF trong ZIP không vào kho');
    await staff.waitForTimeout(500);
  }
  const python = sql(`SELECT id FROM catalog.instance WHERE tenant_id = ${tenant} AND title = 'Giáo trình Lập trình Python'`).trim();
  assert.equal(sql(`SELECT org_unit || ' ' || visibility FROM catalog.instance WHERE id = '${python}'`).trim(), 'CNTT staff');
  // Chưa cho ai đọc: không có dòng quyền đọc nào.
  assert.equal(sql(`SELECT count(*) FROM access.policy p JOIN repository.digital_object o ON o.id = p.digital_object_id WHERE o.instance_id = '${python}'`).trim(), '0');

  // Chọn lại đúng hai tệp và nhập lại: không trùng, không tải lại tệp đã có.
  await staff.getByRole('button', { name: 'Xem trước' }).click();
  await staff.getByRole('button', { name: 'Nhập 2 dòng đã chọn' }).click();
  await staff.getByRole('heading', { name: 'Tệp PDF: 0 đã gửi, 0 lỗi, 2 bỏ qua' }).waitFor({ timeout: 30_000 });
  assert.equal(sql(`SELECT count(*) FROM catalog.instance WHERE tenant_id = ${tenant} AND title LIKE 'Giáo trình %'`).trim(), '2');
  console.log('Tiện ích: nhập bảng tính kèm ZIP, PDF vào đúng biểu ghi ở chế độ chưa cho ai đọc; nhập lại không trùng');

  // Trang sửa biểu ghi hiện khoa và bộ sưu tập đã nhập
  await staff.goto(`${base}/bien-muc/${python}`);
  assert.equal(await staff.getByLabel('Khoa', { exact: true }).inputValue(), 'CNTT');
  assert.equal(await staff.getByRole('checkbox', { name: /Giáo trình lập trình/ }).isChecked(), true);
  await staff.getByRole('button', { name: /công bố/i }).click();
  await staff.getByRole('button', { name: 'Gỡ khỏi cổng' }).waitFor();

  // Bảng bản in trên điện thoại
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await staff.context().storageState() })).newPage();
  await phone.goto(`${base}/bien-muc/${recordWithCopies}`);
  const copies = phone.getByRole('region', { name: 'Danh sách bản in' });
  await copies.waitFor();
  assert.ok(await copies.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'bảng bản in vẫn phải kéo ngang trên điện thoại');
  const shelf = phone.locator('.copies td[data-label="Kệ"]').first();
  assert.equal(await shelf.innerText(), 'C1-07');
  assert.equal(await shelf.evaluate((td) => getComputedStyle(td, '::before').content), '"Kệ: "');
  assert.ok(await shelf.evaluate((td) => td.getBoundingClientRect().right <= window.innerWidth));
  await copies.scrollIntoViewIfNeeded();
  await shot(phone, 'tien-ich-ban-in-dien-thoai');
  await phone.close();
  console.log('Tiện ích: bảng bản in trên điện thoại thành thẻ, không khuất cột');

  // Bạn đọc: gợi ý khi gõ, lọc theo khoa, trích dẫn
  const search = reader.locator('#q');
  for (let i = 0; ; i++) {
    await reader.goto(`http://${web}:${webPort}/vi/tim-kiem?q=giao+trinh+lap+trinh`);
    if (await reader.getByRole('link', { name: 'Giáo trình Lập trình Python' }).count()) break;
    assert.ok(i < 60, 'công bố rồi mà bạn đọc không tìm thấy');
    await reader.waitForTimeout(500);
  }
  const unit = reader.getByRole('checkbox', { name: /Khoa Công nghệ thông tin/ });
  await unit.check();
  await reader.waitForURL(/unit=CNTT/);
  await reader.getByRole('link', { name: 'Giáo trình Lập trình Python' }).waitFor();
  await shot(reader, 'tien-ich-loc-khoa');
  await search.fill('');
  await search.pressSequentially('giao trinh lap', { delay: 30 });
  const option = reader.getByRole('option', { name: /Giáo trình Lập trình Python/ });
  await option.waitFor();
  assert.equal(await search.getAttribute('aria-expanded'), 'true');
  await shot(reader, 'tien-ich-goi-y');
  await search.press('ArrowDown');
  assert.equal(await option.getAttribute('aria-selected'), 'true');
  await search.press('Enter');
  await reader.waitForURL(`**/vi/tai-lieu/${python}/**`);
  await reader.getByText('Khoa Công nghệ thông tin').waitFor();
  const citation = reader.locator('.citation');
  assert.equal(await citation.innerText(), `Nguyễn, V. A. (2024). Giáo trình Lập trình Python. http://${web}:${webPort}/vi/tai-lieu/${python}`);
  assert.equal(await citation.locator('i').innerText(), 'Giáo trình Lập trình Python');
  const download = (format) => reader.evaluate(async (url) => {
    const reply = await fetch(url);
    return { disposition: reply.headers.get('content-disposition'), text: await reply.text() };
  }, `/api/trich-dan/${python}?dinh-dang=${format}`);
  const ris = await download('ris');
  assert.match(ris.disposition, /attachment; filename="trich-dan-[0-9a-f]{8}\.ris"/);
  assert.match(ris.text, /^TY {2}- BOOK\r\nAU {2}- Nguyễn, Văn An\r\n/);
  assert.match((await download('bibtex')).text, /^@book\{nguyen2024giao,/);
  await reader.locator('#trich-dan').scrollIntoViewIfNeeded();
  await shot(reader, 'tien-ich-trich-dan');
  console.log('Tiện ích: bạn đọc dùng gợi ý bằng bàn phím, lọc theo khoa, chép và tải trích dẫn');
  await reader.close();
}
