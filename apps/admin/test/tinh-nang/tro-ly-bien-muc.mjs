// Trợ lý AI (docs/dac-ta/assistant-ung-dung.md) bằng trình duyệt thật. Mặc định trường chưa bật trợ lý: trang gợi ý phải báo rõ và
// không đụng tới biểu ghi; ô cho AI dùng nội dung ở quyền đọc được lưu lại. Chạy trọn luồng với nhà cung cấp giả bằng:
//   ALLOW_HTTP=1 ASSISTANT_PROVIDER=gia-lap scripts/thu-chay.sh
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makePdf } from '../../../api/test/pdf.mjs';
import { datQuyen } from '../ban-doc-online.mjs';

export default async function troLyBienMuc({ staff, shot, sql, admin, adminPort, open, web, webPort, slug, idp }) {
  const base = `http://${admin}:${adminPort}`;
  const title = 'Thổ nhưỡng học cho trợ lý';
  await staff.setViewportSize({ width: 1280, height: 900 }); // bài trước để cỡ điện thoại

  await staff.goto(`${base}/bien-muc/moi`);
  await staff.getByLabel('Nhan đề (bắt buộc)').fill(title);
  await staff.getByRole('button', { name: 'Lưu nháp' }).click();
  await staff.waitForURL(/\/bien-muc\/[0-9a-f-]{36}$/);
  const id = staff.url().split('/').at(-1);
  const version = () => sql(`SELECT version FROM catalog.instance WHERE id = '${id}'`).trim();
  const before = version();

  await staff.getByRole('link', { name: 'Gợi ý bằng AI' }).click();
  await staff.waitForURL(`**/tro-ly-bien-muc/${id}`);
  await staff.getByRole('button', { name: 'Xin gợi ý' }).click();
  await staff.getByText('Trợ lý AI chưa được bật cho trường.', { exact: false }).waitFor();
  assert.equal(await staff.getByRole('button', { name: 'Ghi vào biểu ghi' }).count(), 0);
  assert.equal(version(), before);
  await shot(staff, 'tro-ly-bien-muc');

  await staff.getByRole('navigation', { name: 'Nghiệp vụ' }).getByRole('link', { name: 'Trợ lý biên mục' }).click();
  await staff.getByRole('searchbox', { name: 'Tìm biểu ghi' }).fill(title);
  await staff.getByRole('button', { name: 'Tìm' }).click();
  await staff.getByRole('link', { name: title }).click();
  await staff.waitForURL(`**/tro-ly-bien-muc/${id}`);

  // Ô cho AI dùng nội dung: mặc định không đánh dấu, đánh dấu thì lưu lại.
  await staff.goto(`${base}/bien-muc/${id}`);
  const online = staff.getByRole('region', { name: /^Bản đọc online/ });
  await online.getByLabel('Tệp PDF').setInputFiles({ name: 'tho-nhuong.pdf', mimeType: 'application/pdf', buffer: makePdf() });
  await datQuyen(online, 'Thành viên trường, chỉ đọc trên trang');
  const allow = online.getByRole('checkbox', { name: 'Cho trợ lý AI dùng nội dung (giấy phép cho phép)' });
  assert.equal(await allow.isChecked(), false);
  await allow.check();
  await online.getByRole('button', { name: 'Tải lên' }).click();
  await online.getByText('Đã quét sạch và đưa vào kho: Toàn văn.').waitFor({ timeout: 60_000 });
  await online.getByText('Giấy phép cho phép trợ lý AI dùng nội dung.').waitFor();
  assert.equal(sql(`SELECT l.allow_ai FROM repository.digital_object o
                      JOIN access.policy p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
                      JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
                     WHERE o.instance_id = '${id}'`).trim(), 't');
  console.log('Trợ lý biên mục: chưa bật thì báo rõ và không đụng biểu ghi; quyền cho AI dùng nội dung được lưu');
  if (process.env.ASSISTANT_PROVIDER !== 'gia-lap') return;
  await tronLuongGiaLap({ staff, shot, sql, open, base, webBase: `http://${web}:${webPort}`, slug, idp, id, title });
}

/** Gợi ý rồi ghi; sinh viên hỏi trên học liệu và tìm bằng câu hỏi; giảng viên tắt. Trả lại cờ tắt khi xong. */
async function tronLuongGiaLap({ staff, shot, sql, open, base, webBase, slug, idp, id, title }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'assistant', true)
       ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  const fits = async (page, name) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
    await shot(page, name);
    await page.setViewportSize({ width: 1280, height: 900 });
  };

  await staff.goto(`${base}/tro-ly-bien-muc/${id}`);
  await staff.getByRole('button', { name: 'Xin gợi ý' }).click();
  await staff.getByText('Do AI tạo, hãy kiểm tra trước khi ghi.').waitFor();
  await staff.getByText('Dựa trên toàn văn', { exact: false }).waitFor();
  assert.equal(await staff.getByRole('button', { name: 'Ghi vào biểu ghi' }).isDisabled(), true); // chưa chọn gì
  await staff.getByRole('group', { name: 'Từ khoá mới' }).getByRole('checkbox').first().check();
  await staff.getByLabel('Dùng tóm tắt này', { exact: false }).check();
  await shot(staff, 'tro-ly-bien-muc-goi-y');
  await staff.getByRole('button', { name: 'Ghi vào biểu ghi' }).click();
  await staff.getByText('Đã ghi vào biểu ghi.').waitFor();
  assert.equal(sql(`SELECT count(*) FROM catalog.instance_subject WHERE instance_id = '${id}'`).trim(), '1');
  await fits(staff, 'tro-ly-bien-muc-dien-thoai');

  // Công bố, đưa vào học liệu của một lớp, chờ việc nền lập chỉ mục (mỗi phút một lượt).
  sql(`UPDATE catalog.instance SET visibility = 'public', first_public_at = now() WHERE id = '${id}'`);
  sql(`INSERT INTO course.course (tenant_id, code, title) VALUES (${tenant}, 'TL101', '{"vi":"Thổ nhưỡng đại cương"}')`);
  sql(`INSERT INTO course.section (tenant_id, course_id, external_id, term, valid)
       SELECT tenant_id, id, 'TL101-1', 'HK1', daterange(current_date - 30, current_date + 30) FROM course.course WHERE tenant_id = ${tenant} AND code = 'TL101'`);
  sql(`INSERT INTO course.reading_item (tenant_id, course_id, instance_id, requirement, matched_by)
       SELECT tenant_id, id, '${id}', 'required', 'librarian' FROM course.course WHERE tenant_id = ${tenant} AND code = 'TL101'`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TL-SV', 'Vũ Sinh Viên Hỏi'), (${tenant}, 'TL-GV', 'Đỗ Giảng Viên Tắt')`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid)
       SELECT tenant_id, id, CASE external_id WHEN 'TL-GV' THEN 'lecturer' ELSE 'undergraduate' END, daterange(current_date - 30, current_date + 30)
         FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('TL-SV', 'TL-GV')`);
  sql(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role)
       SELECT s.tenant_id, s.id, p.id, CASE p.external_id WHEN 'TL-GV' THEN 'teacher' ELSE 'student' END
         FROM course.section s JOIN iam.person p ON p.tenant_id = s.tenant_id AND p.external_id IN ('TL-SV', 'TL-GV')
        WHERE s.tenant_id = ${tenant} AND s.external_id = 'TL101-1'`);
  for (let n = 0; sql(`SELECT count(*) FROM assistant.document WHERE tenant_id = ${tenant} AND indexed_at IS NOT NULL`).trim() === '0'; n++) {
    assert.ok(n < 150, 'việc nền chưa lập chỉ mục trợ lý sau 150 giây');
    await staff.waitForTimeout(1_000);
  }

  const enter = async (code) => {
    const page = await open();
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(`${webBase}/api/auth/login?ve=/tai-khoan`);
    await page.getByRole('link', { name: 'Trợ lý AI' }).click();
    await page.getByRole('heading', { level: 1, name: 'Trợ lý AI' }).waitFor();
    return page;
  };
  const student = await enter('TL-SV');
  const ask = student.getByRole('region', { name: 'Hỏi trên học liệu của môn' });
  await ask.getByLabel('Câu hỏi').fill('tu khoa chan 2');
  await ask.getByRole('button', { name: 'Hỏi' }).click();
  await ask.getByText('Nội dung do AI tạo', { exact: false }).waitFor();
  assert.match(await ask.getByRole('link', { name: /trang 2/ }).getAttribute('href'), /^\/vi\/doc\/[0-9a-f-]{36}\?trang=2$/);
  const find = student.getByRole('region', { name: 'Tìm tài liệu bằng câu hỏi' });
  await find.getByLabel('Bạn cần tài liệu về điều gì?').fill('Có tài liệu nào về thổ nhưỡng học không?');
  await find.getByRole('button', { name: 'Tìm' }).click();
  await find.getByRole('link', { name: title }).waitFor();
  await find.getByText('Vì sao phù hợp:').first().waitFor();
  await shot(student, 'tro-ly-ban-doc');
  await fits(student, 'tro-ly-ban-doc-dien-thoai');

  const teacher = await enter('TL-GV');
  await teacher.getByRole('switch', { name: /TL101/ }).click();
  await teacher.getByText('TL101 · Thổ nhưỡng đại cương: đang tắt').waitFor();
  await shot(teacher, 'tro-ly-giang-vien');
  await ask.getByRole('button', { name: 'Hỏi' }).click(); // trang của sinh viên mở từ trước
  await ask.getByText('Không tìm thấy câu trả lời trong học liệu', { exact: false }).waitFor();

  sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'assistant'`);
  await fetch(`${process.env.OPENSEARCH_URL ?? 'http://127.0.0.1:9200'}/${slug}-chunks-v1`, { method: 'DELETE' });
  console.log('Trợ lý AI trọn luồng (nhà cung cấp giả): gợi ý rồi ghi, hỏi đáp dẫn đến trang, tìm bằng câu hỏi, giảng viên tắt');
}
