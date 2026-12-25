// Mượn trả bằng trình duyệt thật (docs/14-muon-tra.md, mục 14.8): thủ thư quét thẻ, quét sách, biên mục khi mượn;
// bạn đọc tự gia hạn, người khác đặt trước khi hết sách; trả sách thì máy báo giữ cho người đặt; thu phí tại quầy.
// Do thu-cong-quan-tri.mjs gọi sau trọn luồng, cùng trường và cùng máy chủ định danh giả.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launch, startMedia } from '../../web/test/doc-online.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const WEB_PORT = 3998;

export async function muonTra({ web, admin, adminPort, slug, secrets, sql, idp, staff, borrower }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const person = (code) => `(SELECT id FROM iam.person WHERE tenant_id = ${tenant} AND external_id = '${code}')`;
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES (${tenant}, ${person('TT-1')}, 'circulation_manager')`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'SV-2', 'Bạn đọc thứ hai')`);
  for (const code of ['SV-1', 'SV-2']) {
    sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES (${tenant}, ${person(code)}, 'undergraduate', '[2020-01-01,2100-01-01)')`);
  }
  sql(`INSERT INTO circulation.rule (tenant_id, priority, max_loans, loan_days, max_renewals, fine_per_day, fine_cap)
       VALUES (${tenant}, 10, 5, 14, 2, 2000, 100000)`);
  const instance = sql(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
                        VALUES (${tenant}, 'book', 'Kinh tế vĩ mô căn bản', 'public', now()) RETURNING id`).trim().split('\n')[0];
  sql(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf)
       SELECT ${tenant}, '${instance}', id, 'KT-001', 'B2-01' FROM iam.library WHERE tenant_id = ${tenant} AND code = 'CS1'`);

  const { env, media } = await startMedia([slug], secrets);
  const portal = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: at('../../web'), env: { ...env, ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const browser = await launch();
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.setDefaultTimeout(15_000);
    return page;
  };
  const shot = async (page, name) => {
    if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`), fullPage: true });
  };
  try {
    // Thủ thư cho mượn: quét thẻ, quét sách, rồi một cuốn chưa có trong hệ thống
    const desk = await open();
    idp.user = staff;
    await desk.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/quay`);
    await desk.getByRole('heading', { name: 'Mượn sách' }).waitFor();
    await desk.getByLabel('Quét thẻ bạn đọc').fill('SV-1');
    await desk.getByLabel('Quét thẻ bạn đọc').press('Enter');
    await desk.getByRole('heading', { name: 'Bạn đọc trường 1' }).waitFor();
    const scan = desk.getByLabel('Quét sách để cho mượn');
    assert.equal(await scan.evaluate((input) => input === document.activeElement), true, 'ô quét sách phải được chọn sẵn');
    // Đầu đọc quét cuốn sau khi màn hình còn đang tải lại hồ sơ: không cuốn nào được bỏ sót.
    await desk.route('**/api/quay/patrons/*', async (route) => { await sleep(1500); await route.continue(); });
    await scan.fill('KT-001');
    await scan.press('Enter');
    await desk.getByText('Đã cho mượn: Kinh tế vĩ mô căn bản').waitFor();
    await scan.fill('KHONG-CO-1');
    await scan.press('Enter');
    const quick = desk.getByRole('dialog', { name: 'Mã vạch KHONG-CO-1 chưa có' });
    await quick.getByLabel('Nhan đề').fill('Tập bài giảng nội bộ');
    await desk.unroute('**/api/quay/patrons/*');
    await quick.getByRole('button', { name: 'Tạo và cho mượn' }).click();
    await desk.getByText('Đã tạo nhanh và cho mượn: Tập bài giảng nội bộ').waitFor();
    await desk.getByRole('heading', { name: 'Đang mượn (2)' }).waitFor();
    await shot(desk, 'muon-tra-quay-muon');
    console.log('Mượn trả: thủ thư quét thẻ, quét sách, biên mục khi mượn');

    // Bạn đọc tự gia hạn trên cổng
    const reader = await open();
    idp.user = borrower;
    for (let i = 0; ; i++) {
      const loaded = await reader.goto(`http://${web}:${WEB_PORT}/api/auth/login?ve=/tai-khoan`).catch(() => null);
      if (loaded?.ok()) break;
      assert.ok(i < 60, 'cổng bạn đọc không khởi động');
      await reader.waitForTimeout(500);
    }
    await reader.getByRole('heading', { name: 'Sách đang mượn (2)' }).waitFor();
    await reader.getByRole('button', { name: 'Gia hạn Kinh tế vĩ mô căn bản' }).click();
    await reader.getByText('Đã gia hạn.').waitFor();
    await reader.getByText(/đã gia hạn 1\/2 lần/).waitFor();
    await shot(reader, 'muon-tra-tai-khoan');

    // Người khác thấy hết sách thì đặt trước
    const second = await open();
    idp.user = { sub: randomUUID(), code: 'SV-2' };
    await second.goto(`http://${web}:${WEB_PORT}/api/auth/login?ve=/vi/tai-lieu/${instance}`);
    await second.getByText('Đang được mượn hết').waitFor();
    await second.getByRole('button', { name: /^Đặt trước, nhận tại Cơ sở chính/ }).click();
    await second.getByText('Đã đặt trước.').waitFor();
    assert.equal(await second.getByRole('button', { name: /^Đặt trước/ }).count(), 0, 'đã đặt rồi mà vẫn mời đặt');
    await shot(second, 'muon-tra-dat-truoc');
    console.log('Mượn trả: bạn đọc tự gia hạn; người khác đặt trước khi hết sách');

    // Trả sách: máy báo giữ cho người đặt trước; phiếu và danh sách chờ lấy
    await desk.goto(`http://${admin}:${adminPort}/quay/tra`);
    const back = desk.getByLabel('Quét sách được trả');
    await back.fill('KT-001');
    await back.press('Enter');
    await desk.getByText('Đặt riêng ra: giữ cho Bạn đọc thứ hai (SV-2)').waitFor();
    await shot(desk, 'muon-tra-quay-tra');
    await desk.goto(`http://${admin}:${adminPort}/quay/cho-lay`);
    await desk.getByRole('cell', { name: 'Bạn đọc thứ hai (SV-2)' }).waitFor();
    await second.goto(`http://${web}:${WEB_PORT}/tai-khoan`);
    await second.getByText(/Sách đã về\. Mời bạn đến lấy tại Cơ sở chính/).waitFor();
    console.log('Mượn trả: trả sách thì giữ cho người đặt trước, cả hai bên đều thấy');

    // Phạt và thu phí tại quầy
    sql(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES (${tenant}, ${person('SV-1')}, 'fine', 6000)`);
    await desk.goto(`http://${admin}:${adminPort}/quay`);
    await desk.getByLabel('Quét thẻ bạn đọc').fill('SV-1');
    await desk.getByLabel('Quét thẻ bạn đọc').press('Enter');
    await desk.getByText('Bạn đọc còn nợ phí, cần nộp trước khi mượn').waitFor();
    await desk.getByRole('button', { name: 'Thu tiền' }).click();
    const fee = desk.getByRole('dialog', { name: 'Thu tiền tại quầy' });
    await fee.getByLabel('Số biên lai').fill('BL-0001');
    await fee.getByRole('button', { name: 'Ghi khoản thu' }).click();
    await desk.getByText(/Đã thu 6\.000 đ\. Còn nợ 0 đ\./).waitFor();
    await desk.getByRole('button', { name: 'Kiểm tra' }).click();
    await desk.getByText('Chưa hoàn tất với thư viện').waitFor(); // còn một cuốn đang mượn
    await shot(desk, 'muon-tra-phi');
    await desk.goto(`http://${admin}:${adminPort}/quay/luat`);
    await desk.getByRole('region', { name: 'Bảng luật mượn' }).waitFor();
    await shot(desk, 'muon-tra-luat');
    console.log('Mượn trả: thu phí có biên lai, kiểm tra không nợ, bảng luật mượn');

    // Ghi đè chặn: thủ thư xin, quản lý khác duyệt, quét lại thì mượn được
    sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TT-2', 'Quản lý thứ hai')`);
    sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES (${tenant}, ${person('TT-2')}, 'circulation_manager')`);
    sql(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
         SELECT ${tenant}, '${instance}', id, 'KT-002' FROM iam.library WHERE tenant_id = ${tenant} AND code = 'CS1'`);
    sql(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES (${tenant}, ${person('SV-1')}, 'fine', 4000)`);
    const findPatron = async (code, name) => {
      await desk.goto(`http://${admin}:${adminPort}/quay`);
      await desk.getByLabel('Quét thẻ bạn đọc').fill(code);
      await desk.getByLabel('Quét thẻ bạn đọc').press('Enter');
      await desk.getByRole('heading', { name }).waitFor();
    };
    await findPatron('SV-1', 'Bạn đọc trường 1');
    await scan.fill('KT-002');
    await scan.press('Enter');
    await desk.getByRole('button', { name: 'Xin duyệt cho mượn KT-002' }).click();
    const request = desk.getByRole('dialog', { name: 'Xin duyệt cho mượn KT-002' });
    await request.getByLabel('Lý do').fill('Cần cho khoá luận');
    await request.getByRole('button', { name: 'Gửi yêu cầu' }).click();
    await desk.getByText('Đã gửi yêu cầu.').waitFor();
    const approver = await open();
    idp.user = { sub: randomUUID(), code: 'TT-2', amr: ['totp'] }; // nhân viên phải đăng nhập hai lớp
    await approver.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/quay/duyet`);
    await approver.getByRole('button', { name: /^Duyệt cho Bạn đọc trường 1/ }).click();
    await approver.getByText(/Đã duyệt bởi Quản lý thứ hai/).waitFor();
    await shot(approver, 'muon-tra-duyet');
    await scan.fill('KT-002');
    await scan.press('Enter');
    await desk.getByText('Đã cho mượn: Kinh tế vĩ mô căn bản').waitFor();
    console.log('Mượn trả: ghi đè chặn cần quản lý khác duyệt rồi quét lại');

    // Đặt trước hộ: cuốn duy nhất của giáo trình tạo nhanh đang có người mượn
    await findPatron('SV-2', 'Bạn đọc thứ hai');
    await desk.getByLabel('Tìm tài liệu để đặt trước').fill('tap bai giang');
    await desk.getByRole('button', { name: 'Tìm tài liệu' }).click();
    await desk.getByRole('button', { name: /^Đặt trước Tập bài giảng nội bộ, nhận tại/ }).click();
    await desk.getByText('Đã đặt trước “Tập bài giảng nội bộ”').waitFor();
    await shot(desk, 'muon-tra-dat-ho');

    await desk.goto(`http://${admin}:${adminPort}/quay/lich-nghi`);
    await desk.getByLabel('Từ ngày').fill('2090-09-02');
    await desk.getByLabel('Ghi chú').fill('Quốc khánh');
    await desk.getByRole('button', { name: 'Ghi ngày nghỉ' }).click();
    await desk.getByText(/Đã ghi 1 ngày nghỉ|Đã ghi 2 ngày nghỉ/).waitFor();
    await desk.getByRole('cell', { name: 'Quốc khánh' }).waitFor();
    await shot(desk, 'muon-tra-lich-nghi');
    console.log('Mượn trả: đặt trước hộ ở quầy, thêm ngày nghỉ');

    await reader.goto(`http://${web}:${WEB_PORT}/tai-khoan`);
    await reader.getByRole('button', { name: 'Giữ lịch sử mượn của tôi' }).click();
    await reader.getByText('Từ nay thư viện giữ lịch sử mượn của bạn.').waitFor();
    await reader.getByRole('button', { name: 'Ngừng giữ lịch sử' }).waitFor();
    await shot(reader, 'muon-tra-lich-su');
    console.log('Mượn trả: bạn đọc chọn giữ lịch sử mượn');

    // Liên cơ sở: bật cờ, đặt ở cơ sở 2 cuốn của cơ sở chính; gửi, nhận, cho mượn, trả thì gửi về
    sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'interbranch_loans', true)`);
    const branch = sql(`INSERT INTO iam.library (tenant_id, code, name) VALUES (${tenant}, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`).trim().split('\n')[0];
    const moved = sql(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
                       VALUES (${tenant}, 'book', 'Luật hiến pháp', 'public', now()) RETURNING id`).trim().split('\n')[0];
    sql(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
         SELECT ${tenant}, '${moved}', id, 'LH-001' FROM iam.library WHERE tenant_id = ${tenant} AND code = 'CS1'`);
    await second.goto(`http://${web}:${WEB_PORT}/vi/tai-lieu/${moved}`);
    await second.getByText('Cơ sở khác còn sách').waitFor();
    await second.getByRole('button', { name: 'Đặt trước, nhận tại Cơ sở 2' }).click();
    await second.getByText('Đã đặt trước.').waitFor();
    await second.goto(`http://${web}:${WEB_PORT}/tai-khoan`);
    await second.getByText(/đang chuyển từ cơ sở khác tới Cơ sở 2/).waitFor();
    await desk.goto(`http://${admin}:${adminPort}/quay/dieu-chuyen`);
    await desk.getByRole('button', { name: 'Đã gửi Luật hiến pháp' }).click();
    await desk.getByText(/Đã ghi gửi đi: Luật hiến pháp/).waitFor();
    await desk.goto(`http://${admin}:${adminPort}/quay/dieu-chuyen?co-so=${branch}`);
    await shot(desk, 'muon-tra-dieu-chuyen');
    await desk.getByRole('button', { name: 'Đã nhận Luật hiến pháp' }).click();
    await desk.getByText(/Đặt riêng ra: giữ cho Bạn đọc thứ hai/).waitFor();
    await second.reload();
    await second.getByText(/Mời bạn đến lấy tại Cơ sở 2/).waitFor();
    await findPatron('SV-2', 'Bạn đọc thứ hai');
    await scan.fill('LH-001');
    await scan.press('Enter');
    await desk.getByText('Đã cho mượn: Luật hiến pháp').waitFor();
    await desk.goto(`http://${admin}:${adminPort}/quay/tra`);
    await back.fill('LH-001');
    await back.press('Enter');
    await desk.getByText(/gửi sang Cơ sở chính \(trả về cơ sở chủ\)/).waitFor();
    await shot(desk, 'muon-tra-gui-ve');
    sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'interbranch_loans'`);
    console.log('Mượn trả: liên cơ sở gửi, nhận, cho mượn ở cơ sở khác, trả thì gửi về');
  } finally {
    await browser.close();
    portal.kill();
    media.kill();
  }
}
