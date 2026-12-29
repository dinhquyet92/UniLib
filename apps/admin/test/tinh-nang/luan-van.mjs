// Nộp và duyệt luận văn bằng trình duyệt thật (docs/13): học viên soạn, tải PDF và nộp trên cổng bạn đọc;
// giảng viên hướng dẫn trả lại rồi đồng ý; thủ thư kho số duyệt, đặt quyền đọc và công bố; bạn đọc tìm thấy.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makePdf } from '../../../api/test/pdf.mjs';
import { readerReady } from '../../../web/test/cho-trinh-doc.mjs';

export default async function luanVan({ open, shot, web, webPort, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const email = `gv-lv@${slug}.example`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name, email) VALUES
         (${tenant}, 'HV-LV', 'Trần Học Viên', NULL), (${tenant}, 'GV-LV', 'Nguyễn Giảng Viên', '${email}'),
         (${tenant}, 'TT-LV', 'Lê Thủ Thư Kho Số', NULL)`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, org_unit, valid)
       SELECT tenant_id, id, CASE external_id WHEN 'HV-LV' THEN 'postgraduate' ELSE 'lecturer' END, 'CNTT', daterange('2020-01-01', NULL)
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('HV-LV', 'GV-LV')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'repository_manager' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TT-LV'`);
  sql(`WITH c AS (INSERT INTO catalog.collection (tenant_id, code, name) VALUES (${tenant}, 'luan-van-ths', '{"vi":"Luận văn thạc sĩ"}') RETURNING tenant_id, id)
       INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) SELECT tenant_id, id, 'master', '{"vi":"Luận văn thạc sĩ"}' FROM c`);
  const signIn = async (page, base, code, path) => {
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(`${base}/api/auth/login?ve=${encodeURIComponent(path)}`);
  };
  const portal = `http://${web}:${webPort}`;
  const title = 'Phát hiện cảnh báo sớm lũ quét bằng ảnh vệ tinh';

  // Học viên soạn và nộp
  const student = await open();
  await signIn(student, portal, 'HV-LV', '/tai-khoan/luan-van');
  await student.getByText('Bạn chưa nộp luận văn nào.').waitFor();
  await student.getByRole('button', { name: 'Bắt đầu soạn' }).click();
  await student.waitForURL(/\/tai-khoan\/luan-van\/[0-9a-f-]{36}$/);
  assert.equal(await student.getByLabel('Khoa, viện').inputValue(), 'CNTT');
  await student.getByRole('button', { name: 'Nộp luận văn' }).click();
  await student.getByText('Hãy nhập nhan đề').waitFor();
  await student.getByText('Hãy tải lên toàn văn dạng PDF').waitFor();
  await student.getByLabel('Nhan đề').fill(title);
  await student.getByLabel('Năm bảo vệ').fill('2026');
  await student.getByLabel('Từ khoá').fill('Lũ quét; Ảnh vệ tinh; Học máy');
  await student.getByLabel('Tóm tắt tiếng Việt').fill('Luận văn đề xuất phương pháp phát hiện sớm nguy cơ lũ quét.\n\nThử nghiệm tại ba tỉnh miền núi phía Bắc.');
  await student.getByLabel('Email trường của giảng viên hướng dẫn').fill('khong-co@x.example');
  await student.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await student.getByText('Không tìm thấy giảng viên đang công tác có email này').waitFor();
  await student.getByLabel('Email trường của giảng viên hướng dẫn').fill(email.toUpperCase());
  await student.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await student.getByText('Đã lưu bản nháp.').waitFor();
  await student.locator('input[type=file]').setInputFiles({ name: 'chuong-trinh.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ') });
  await student.getByText('Tệp này không phải PDF').waitFor();
  await student.locator('input[type=file]').setInputFiles({ name: 'luan-van.pdf', mimeType: 'application/pdf', buffer: makePdf({ pages: 4 }) });
  await student.getByText(/4 trang/).waitFor({ timeout: 60_000 });
  await student.getByRole('button', { name: 'Nộp luận văn' }).click();
  await student.getByText('Hãy đọc và đồng ý thoả thuận bản quyền').waitFor();
  await shot(student, 'luan-van-soan');
  await student.getByRole('checkbox').check();
  await student.getByRole('button', { name: 'Nộp luận văn' }).click();
  await student.getByText('Đang chờ Nguyễn Giảng Viên duyệt').waitFor();
  assert.equal(await student.getByRole('button', { name: 'Lưu bản nháp' }).count(), 0);
  const id = student.url().split('/').at(-1);
  const instance = sql(`SELECT instance_id FROM repository.submission WHERE id = '${id}'`).trim();
  console.log('Luận văn: học viên soạn, tệp sai và thiếu mục được chỉ đúng chỗ, nộp xong thì không sửa được');

  // Giảng viên hướng dẫn trả lại, học viên sửa, nộp lại, giảng viên đồng ý
  const lecturer = await open();
  await signIn(lecturer, portal, 'GV-LV', '/tai-khoan/luan-van');
  await lecturer.getByRole('heading', { name: 'Chờ tôi duyệt (1)' }).waitFor();
  await lecturer.getByRole('link', { name: title }).click();
  await lecturer.getByText('Trần Học Viên (HV-LV)').waitFor();
  await lecturer.getByRole('radio', { name: /Trả lại để học viên sửa/ }).check();
  await lecturer.getByRole('button', { name: 'Trả lại' }).click();
  await lecturer.getByText('Hãy ghi rõ điều cần sửa hoặc lý do').waitFor();
  await lecturer.getByLabel('Cần sửa gì').fill('Bổ sung tóm tắt tiếng Anh.');
  await lecturer.getByRole('button', { name: 'Trả lại' }).click();
  await lecturer.getByText('Đã trả lại cho học viên.').waitFor();
  await shot(lecturer, 'luan-van-gvhd');
  await student.reload();
  await student.getByText('Bổ sung tóm tắt tiếng Anh.').first().waitFor();
  await student.getByLabel('Tóm tắt tiếng Anh').fill('This thesis proposes an early warning method for flash floods.');
  await student.getByRole('checkbox').check();
  await student.getByRole('button', { name: 'Nộp lại' }).click();
  await student.getByText('Đang chờ Nguyễn Giảng Viên duyệt').waitFor();
  await lecturer.reload();
  // Đọc thử trước khi đồng ý: trình đọc mở được tài liệu chưa công bố, không có nút tải về.
  await lecturer.getByRole('link', { name: 'Đọc Toàn văn' }).click();
  await readerReady(lecturer);
  assert.equal(await lecturer.getByRole('button', { name: 'Tải về' }).count(), 0);
  await shot(lecturer, 'luan-van-gvhd-doc');
  await lecturer.goBack();
  await lecturer.getByRole('button', { name: 'Đồng ý' }).click();
  await lecturer.getByText('Đã chuyển cho thư viện.').waitFor();
  console.log('Luận văn: giảng viên trả lại có ghi chú, học viên sửa và nộp lại, giảng viên đồng ý');

  // Thủ thư kho số duyệt và công bố
  const staff = await open();
  await signIn(staff, `http://${admin}:${adminPort}`, 'TT-LV', '/luan-van');
  await staff.waitForURL('**/luan-van');
  assert.equal(await staff.getByRole('link', { name: 'Biểu ghi' }).count(), 0); // không có vai trò biên mục
  await staff.getByRole('link', { name: title }).click();
  await staff.getByText('Trần Học Viên (HV-LV)').waitFor();
  await staff.getByLabel('Phụ đề').fill('Nghiên cứu tại miền núi phía Bắc');
  await staff.getByRole('button', { name: 'Lưu thông tin' }).click();
  await staff.getByText('Đã lưu thông tin luận văn.').waitFor();
  await staff.getByRole('radio', { name: /Thành viên trường, chỉ đọc trên trang/ }).check();
  await shot(staff, 'luan-van-thu-thu');
  const review = staff.url();
  idp.user = { sub: sql(`SELECT idp_subject FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TT-LV'`).trim(), code: 'TT-LV', amr: ['totp'] };
  await staff.getByRole('button', { name: 'Đọc thử Toàn văn' }).click();
  await readerReady(staff);
  await staff.goto(review);
  await staff.getByRole('radio', { name: /Thành viên trường, chỉ đọc trên trang/ }).check();
  await staff.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await staff.getByText('Đã duyệt. Bấm Công bố khi trường cho phép.').waitFor();
  assert.equal(sql(`SELECT count(*) FROM platform.outbox WHERE subject = 'submissions/${id}' AND type = 'vn.edu.unilib.submission.approved.v1'`).trim(), '1');
  await staff.getByRole('button', { name: 'Công bố' }).click();
  await staff.getByText('Đã công bố.').first().waitFor();
  assert.equal(sql(`SELECT visibility FROM catalog.instance WHERE id = '${instance}'`).trim(), 'public');
  await shot(staff, 'luan-van-cong-bo');
  console.log('Luận văn: thủ thư sửa thông tin, duyệt kèm quyền đọc, công bố; sự kiện cho đào tạo nằm trong outbox');

  // Thủ thư kho số tự khai loại nhận nộp
  await staff.getByRole('link', { name: 'Loại nhận nộp' }).click();
  await staff.getByRole('button', { name: 'Thêm loại' }).click();
  await staff.getByText('Hãy chọn bậc').waitFor();
  await staff.getByLabel('Tên loại').fill('Khoá luận tốt nghiệp');
  await staff.getByLabel('Bậc').selectOption('bachelor');
  await staff.getByLabel('Bộ sưu tập khi công bố').selectOption({ label: 'Luận văn thạc sĩ' });
  await staff.getByRole('button', { name: 'Thêm loại' }).click();
  await staff.getByText('Đã thêm loại “Khoá luận tốt nghiệp”.').waitFor();
  await shot(staff, 'luan-van-loai-nop');
  await staff.getByRole('button', { name: 'Đóng loại Khoá luận tốt nghiệp' }).click();
  await staff.getByText('Đã đóng loại “Khoá luận tốt nghiệp”.').waitFor();
  console.log('Luận văn: thủ thư kho số thêm và đóng loại nhận nộp trên màn hình');

  // Bạn đọc tìm thấy; học viên thấy đã công bố
  const reader = await open();
  const hit = reader.getByRole('link', { name: title });
  for (let i = 0; ; i++) {
    await reader.goto(`${portal}/vi/tim-kiem?q=lu+quet+anh+ve+tinh`);
    if (await hit.count()) break;
    assert.ok(i < 60, 'công bố rồi mà bạn đọc không tìm thấy luận văn');
    await reader.waitForTimeout(500);
  }
  await hit.click();
  await reader.getByText('Nghiên cứu tại miền núi phía Bắc').first().waitFor();
  await student.reload();
  await student.getByText(/^Đã công bố/).first().waitFor();
  await shot(student, 'luan-van-da-cong-bo');
  console.log('Luận văn: công bố xong bạn đọc tìm thấy không dấu, học viên thấy trạng thái đã công bố');

  // Tuân thủ luận văn (docs/dac-ta/phap-ly-vn.md mục 3.6): bật tính năng, thủ thư giữ thêm vai trò tài liệu hạn chế
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'thesis_compliance', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  await student.goto(`${portal}/tai-khoan/luan-van`);
  await student.getByRole('button', { name: 'Bắt đầu soạn' }).click();
  await student.getByText('Hãy trả lời câu hỏi về bí mật nhà nước').waitFor();
  await student.getByRole('radio', { name: 'Có hoặc tôi không chắc' }).check();
  await student.getByText('Luận văn này không nộp qua hệ thống.').waitFor();
  assert.equal(await student.getByRole('button', { name: 'Bắt đầu soạn' }).count(), 0);
  await shot(student, 'luan-van-bi-mat-nha-nuoc');
  assert.equal(sql(`SELECT count(*) FROM repository.submission WHERE tenant_id = ${tenant} AND submitter_id = (SELECT id FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'HV-LV')`).trim(), '1');

  await student.goto(`${portal}/tai-khoan/luan-van/${id}`);
  await student.getByRole('button', { name: 'Đề nghị hạn chế công bố' }).click();
  await student.getByRole('radio', { name: /Ẩn cả luận văn/ }).check();
  await student.getByRole('button', { name: 'Gửi đề nghị' }).click();
  await student.getByLabel('Căn cứ').and(student.locator('[aria-invalid]')).waitFor();
  await student.getByLabel('Căn cứ').fill('Đang đăng ký sáng chế.');
  await student.getByRole('button', { name: 'Gửi đề nghị' }).click();
  await student.getByText('Đã gửi đề nghị hạn chế công bố.').waitFor();
  await shot(student, 'luan-van-de-nghi-han-che');
  await lecturer.goto(`${portal}/tai-khoan/luan-van/${id}`);
  await lecturer.getByRole('button', { name: 'Xác nhận đề nghị' }).click();
  await lecturer.getByText('Đã xác nhận, chuyển cho thư viện quyết định.').waitFor();

  // Chưa có vai trò thì chỉ thấy "Đề tài hạn chế"
  await staff.goto(review);
  await staff.getByRole('heading', { name: 'Đề tài hạn chế' }).waitFor();
  assert.ok(!(await staff.content()).includes(title), 'thủ thư không có vai trò mà vẫn thấy nhan đề');
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'repository_restricted' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TT-LV'`);
  await staff.goto(review);
  await staff.getByText('Không áp dụng').waitFor(); // trường chưa đặt quy tắc cho bậc thạc sĩ
  await staff.getByRole('link', { name: 'Hạn chế công bố' }).click();
  await staff.getByRole('button', { name: `Quyết đề nghị ${title}` }).click();
  await staff.getByLabel('Số văn bản').fill('12/QĐ-THU');
  await staff.getByLabel('Ngày xét lại').fill('2099-01-01');
  await staff.getByRole('button', { name: 'Chấp nhận, đặt hạn chế' }).click();
  await staff.getByText('Đã đặt hạn chế và đóng quyền đọc.').waitFor();
  assert.equal(sql(`SELECT visibility FROM catalog.instance WHERE id = '${instance}'`).trim(), 'withdrawn');
  await staff.getByRole('link', { name: /^Đang hạn chế/ }).click();
  await staff.getByRole('button', { name: `Đề nghị gỡ ${title}` }).click();
  await staff.getByLabel('Lý do gỡ').fill('Đã được cấp bằng sáng chế.');
  await staff.getByRole('button', { name: 'Gửi đề nghị gỡ' }).click();
  await staff.getByText('Bạn đã đề nghị gỡ, cần người khác duyệt.').waitFor();
  assert.equal(await staff.getByRole('button', { name: `Duyệt gỡ ${title}` }).count(), 0);
  await shot(staff, 'luan-van-han-che');
  const gone = await reader.goto(`${portal}/vi/tai-lieu/${instance}`);
  assert.equal(gone.status(), 404);
  assert.ok(!(await reader.content()).includes(title), 'trang tài liệu còn lộ nhan đề của đề tài hạn chế');
  console.log('Luận văn: hỏi bí mật nhà nước trước khi soạn; đề nghị, xác nhận, đặt hạn chế; gỡ cần người thứ hai; khách không còn thấy gì');

  await staff.getByRole('link', { name: 'Công khai toàn văn' }).click();
  await staff.getByLabel('Bậc').selectOption('master');
  await staff.getByLabel(/Áp dụng cho khoá/).fill('2027-01-01');
  await staff.getByLabel('Căn cứ').fill('Quy chế thử');
  await staff.getByRole('button', { name: 'Thêm quy tắc' }).click();
  await staff.getByText('Đã thêm quy tắc.').waitFor();
  await staff.getByText('Chưa xác minh').first().waitFor();
  await shot(staff, 'luan-van-quy-tac-cong-khai');
  console.log('Luận văn: thủ thư thêm quy tắc thời gian công khai, chưa đối chiếu thì mang nhãn chưa xác minh');
  sql(`DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'thesis_compliance'`);
  for (const page of [student, lecturer, staff, reader]) await page.context().close();
}
