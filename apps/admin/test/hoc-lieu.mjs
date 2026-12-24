// Học liệu theo học phần bằng trình duyệt thật (docs/13): thủ thư nhập ba tệp CSV trên màn hình, xem đối chiếu,
// xác nhận một gợi ý; sinh viên trong lớp mở "Học liệu của tôi" và thấy tài liệu. Do thu-cong-quan-tri.mjs gọi.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../../web/test/doc-online.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const WEB_PORT = 3998;
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export async function hocLieu({ web, admin, adminPort, slug, secrets, sql, idp, staff, borrower }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'course_reserves' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TT-1'`);
  // Một giáo trình đã có trong kho (trùng ISBN), một cuốn gần giống nhan đề còn là bản nháp.
  sql(`WITH i AS (INSERT INTO catalog.instance (tenant_id, kind, title, published_year, visibility, first_public_at)
                  VALUES (${tenant}, 'textbook', 'Kinh tế học vi mô', 2021, 'public', now()) RETURNING tenant_id, id),
            d AS (INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) SELECT tenant_id, id, 'isbn', '9780262033848' FROM i)
       INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
       SELECT i.tenant_id, i.id, l.id, 'KT-' || n FROM i, iam.library l, generate_series(1, 2) n WHERE l.tenant_id = i.tenant_id`);
  sql(`INSERT INTO catalog.instance (tenant_id, kind, title, published_year, visibility)
       VALUES (${tenant}, 'textbook', 'Nguyên lý kinh tế học vĩ mô', 2019, 'staff')`);

  const files = {
    sections: ['ma_hoc_phan,ten_hoc_phan,khoa,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay,si_so',
      `ECO101,Kinh tế học đại cương,KT,ECO101-01,2026-2027.1,${day(-7)},${day(100)},180`,
      `ECO101,Kinh tế học đại cương,KT,ECO101-02,2026-2027.1,${day(-7)},${day(100)},150`],
    enrolments: ['ma_lop_hoc_phan;ma_so;ho_ten;vai_tro', 'ECO101-01;SV-1;Bạn đọc trường 1;sinh_vien', 'ECO101-01;GV-9;Giảng viên Chín;giang_vien'],
    readings: ['ma_hoc_phan,loai,tuan,nhan_de,tac_gia,nam,isbn,vi_tri',
      'ECO101,giao_trinh,1,Kinh tế học vi mô,Nhiều tác giả,2021,978-0-262-03384-8,Chương 1–2',
      'ECO101,bat_buoc,2,Nguyên lý kinh tế học vĩ mô,,2019,,Chương 3',
      'ECO101,tham_khao,3,Kinh tế lượng ứng dụng,Phạm Văn Ba,2018,,'],
  };
  for (const [kind, lines] of Object.entries(files)) writeFileSync(join(secrets, `${kind}.csv`), `\ufeff${lines.join('\r\n')}\r\n`);

  const portal = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: at('../../web'), env: { ...process.env, SECRETS_DIR: secrets, ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const browser = await launch();
  try {
    const open = async (width = 1280) => {
      const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
      page.setDefaultTimeout(15_000);
      return page;
    };
    const shot = async (page, name) => {
      if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`), fullPage: true });
    };

    const page = await open();
    idp.user = staff;
    await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/hoc-lieu/nhap`);
    await page.getByRole('heading', { name: 'Nhập tệp học phần' }).waitFor();
    const load = async (tab, kind, expected) => {
      await page.getByRole('button', { name: tab }).click();
      await page.getByLabel('Chọn tệp CSV').setInputFiles(join(secrets, `${kind}.csv`));
      await page.getByRole('heading', { name: /^Xem trước/ }).waitFor();
      await shot(page, `hoc-lieu-xem-truoc-${kind}`);
      await page.getByRole('button', { name: 'Nhập tệp này' }).click();
      await page.getByRole('status').getByText(expected).waitFor();
    };
    await load('1. Học phần và lớp học phần', 'sections', 'Đã nhập: 2 dòng mới');
    await load('2. Danh sách lớp', 'enrolments', 'Đã nhập: 2 dòng mới');
    await load('3. Danh mục tài liệu (đề cương)', 'readings', 'Đã nhập: 3 dòng mới');
    await page.getByRole('heading', { name: 'Các lần nhập gần đây' }).waitFor();
    await shot(page, 'hoc-lieu-nhap');

    await page.getByRole('link', { name: 'Học liệu', exact: true }).click();
    await page.getByRole('link', { name: 'ECO101 · Kinh tế học đại cương' }).waitFor();
    await page.getByText('1 tài liệu thiếu bản').waitFor();
    await shot(page, 'hoc-lieu-danh-sach');
    await page.getByRole('link', { name: 'ECO101 · Kinh tế học đại cương' }).click();
    // Lớp 01 đã có danh sách (1 sinh viên), lớp 02 chưa có nên lấy sĩ số dự kiến 150.
    await page.getByText('151 người học', { exact: true }).waitFor();
    await page.getByText('Thiếu: cần 8, có 2').waitFor(); // 50 bản trên 1.000 người học
    await shot(page, 'hoc-lieu-hoc-phan');
    await page.getByRole('button', { name: 'Đúng' }).click();
    await page.getByRole('status').getByText('Đã xác nhận “Nguyên lý kinh tế học vĩ mô”.').waitFor();
    await page.getByRole('button', { name: 'Tìm biểu ghi' }).click();
    await page.getByRole('button', { name: 'Tìm', exact: true }).click();
    await page.getByText('Không thấy biểu ghi nào.').waitFor();
    await shot(page, 'hoc-lieu-xac-nhan');
    assert.equal(sql(`SELECT count(*) FROM course.reading_item r JOIN course.course c ON c.id = r.course_id
                       WHERE c.code = 'ECO101' AND r.instance_id IS NOT NULL AND c.tenant_id = ${tenant}`).trim(), '2');
    const csv = await page.evaluate(() => fetch('/api/hoc-lieu/missing').then((r) => r.text()));
    assert.match(csv, /^Mã học phần,.*\r\nECO101,Kinh tế học đại cương,151,Tham khảo,3,Kinh tế lượng ứng dụng,/s);
    const phone = await open(390);
    await phone.goto(page.url());
    await phone.getByRole('heading', { name: 'Danh mục tài liệu' }).waitFor();
    await shot(phone, 'hoc-lieu-hoc-phan-dien-thoai');
    console.log('Học liệu: thủ thư nhập ba tệp, thấy đã có, gợi ý, chưa có và cảnh báo thiếu bản; xác nhận gợi ý trên màn hình');

    const reader = await open();
    idp.user = borrower;
    for (let i = 0; ; i++) {
      const loaded = await reader.goto(`http://${web}:${WEB_PORT}/api/auth/login?ve=/hoc-lieu`).catch(() => null);
      if (loaded?.ok()) break;
      assert.ok(i < 60, 'cổng bạn đọc không khởi động');
      await reader.waitForTimeout(500);
    }
    await reader.getByRole('heading', { name: 'Học liệu của tôi' }).waitFor();
    await reader.getByRole('link', { name: 'Kinh tế học vi mô' }).waitFor();
    assert.equal(await reader.getByText('Thư viện đang bổ sung').count(), 2);
    // Bản nháp vừa được xác nhận vẫn chưa công bố: bạn đọc chỉ thấy nguyên văn đề cương, không có liên kết.
    assert.equal(await reader.getByRole('link', { name: 'Nguyên lý kinh tế học vĩ mô' }).count(), 0);
    await shot(reader, 'hoc-lieu-cua-toi');
    console.log('Học liệu: sinh viên trong lớp thấy tài liệu đã công bố theo tuần; bản nháp không có liên kết');
  } finally {
    await browser.close();
    portal.kill();
  }
}
