// Trợ năng bằng trình duyệt thật (docs/dac-ta/van-hanh.md, mục 3): axe-core mức WCAG 2.1 AA trên các trang chính của
// cổng bạn đọc và ứng dụng thủ thư. Lỗi có sẵn ghi ở tests/a11y/nen.mjs; bài chỉ hỏng khi có lỗi MỚI.
// Tự tạo dữ liệu của mình. Chờ trang theo tiêu đề và liên kết của dữ liệu, hạn chế dựa vào chữ trên giao diện.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import axe from 'axe-core';
import { makePdf } from '../../../api/test/pdf.mjs';
import { quet, soSanh } from '../../../../tests/a11y/kiem-tra.mjs';
import danhSachNen from '../../../../tests/a11y/nen.mjs';
import { readerReady } from '../../../web/test/cho-trinh-doc.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));

const dangNghe = (port) => new Promise((resolve) => {
  const socket = connect(Number(port), '127.0.0.1', () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
});

/** tron-luong.mjs đang giữ cổng web và media-gateway chạy. Nếu sau này nó tắt sớm thì tự bật lại. */
async function batLai(webPort, secrets) {
  const env = { ...process.env, SECRETS_DIR: secrets, S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333', ALLOW_HTTP: '1', NEXT_TELEMETRY_DISABLED: '1' };
  const started = [];
  const run = async (port, args, options) => {
    if (await dangNghe(port)) return;
    started.push(spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'], ...options }));
    for (let i = 0; !(await dangNghe(port)); i++) {
      assert.ok(i < 120, `cổng ${port} không lên`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  await run(process.env.MEDIA_PORT, [at('../../../media-gateway/dist/main.js')], { env: { ...env, PORT: process.env.MEDIA_PORT } });
  await run(webPort, ['node_modules/next/dist/bin/next', 'start', '-p', String(webPort), '-H', '127.0.0.1'], { cwd: at('../../../web'), env });
  return () => started.forEach((child) => child.kill());
}

export default async function troNang({ open, shot, web, webPort, admin, adminPort, slug, sql, idp, secrets }) {
  const tat = await batLai(webPort, secrets);
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const insert = (text) => sql(`${text} RETURNING id`).trim().split('\n')[0];

  // Dữ liệu: một thủ thư đủ mọi vai trò, một bạn đọc đang mượn và đang đặt trước, một cuốn có bản đọc, một học phần, một bài nộp.
  const person = (code, name, email = 'NULL') => insert(`INSERT INTO iam.person (tenant_id, external_id, full_name, email) VALUES (${tenant}, '${code}', '${name}', ${email})`);
  const staff = person('TT-A11Y', 'Thủ Thư Trợ Năng');
  // Vai trò lấy từ manifest của các module API, nên module mới khai vai trò thì màn hình của nó cũng được quét.
  const { MANIFESTS } = await import(at('../../../api/dist/modules.generated.js'));
  const roles = Object.values(MANIFESTS).flatMap((manifest) => Object.keys(manifest.roles ?? {}));
  // Bật hết cờ tính năng để quét màn hình thật, không phải lời báo "đang tắt". Bài khác dùng chung trường nên xong thì trả lại như cũ.
  const features = Object.values(MANIFESTS)
    .flatMap((manifest) => Reflect.getMetadata('providers', manifest.default) ?? [])
    .flatMap(({ provide }) => (typeof provide === 'symbol' && provide.description.startsWith('feature:') ? [provide.description.slice(8)] : []));
  assert.ok(features.length > 0, 'Trợ năng: không tìm thấy cờ tính năng nào');
  const before = sql(`SELECT key || ' ' || enabled::text FROM platform.feature WHERE tenant_id = ${tenant}`).split('\n').filter(Boolean).map((line) => line.trim().split(' '));
  for (const key of features) {
    sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, '${key}', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);
  }
  for (const role of roles) sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES (${tenant}, '${staff}', '${role}')`);
  const reader = person('SV-A11Y', 'Bạn Đọc Trợ Năng');
  const advisor = person('GV-A11Y', 'Giảng Viên Trợ Năng', `'gv-a11y@${slug}.example'`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES (${tenant}, '${reader}', 'undergraduate', '[2020-01-01,2100-01-01)')`);
  const library = sql(`SELECT id FROM iam.library WHERE tenant_id = ${tenant} ORDER BY code LIMIT 1`).trim();

  const title = 'Kiểm thử trợ năng thư viện';
  const record = (name) => insert(`INSERT INTO catalog.instance (tenant_id, kind, title, published_year, abstract, visibility, first_public_at)
    VALUES (${tenant}, 'textbook', '${name}', 2024, '{"vi":"Tóm tắt của tài liệu thử."}', 'public', now())`);
  const instance = record(title);
  const borrowed = record('Cuốn đang mượn để kiểm trợ năng');
  const item = (of, barcode) => insert(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, shelf) VALUES (${tenant}, '${of}', '${library}', '${barcode}', 'A1')`);
  item(instance, 'A11Y-1');
  const loan = insert(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot)
    VALUES (${tenant}, '${item(borrowed, 'A11Y-2')}', '${reader}', '${library}', now() + interval '7 days',
            '{"maxRenewals":2,"loanDays":14,"finePerDay":1000,"lostFee":100000}')`);
  sql(`INSERT INTO circulation.hold (tenant_id, instance_id, person_id, pickup_library) VALUES (${tenant}, '${instance}', '${reader}', '${library}')`);
  sql(`INSERT INTO circulation.ledger (tenant_id, person_id, loan_id, kind, amount) VALUES (${tenant}, '${reader}', '${loan}', 'fine', 5000)`);

  const file = join(secrets, 'tro-nang.pdf');
  writeFileSync(file, makePdf({ pages: 3 }));
  const { stdout } = await promisify(execFile)(process.execPath, [
    at('../../../api/dist/ingest.js'), '--truong', slug, '--bieu-ghi', instance, '--tep', file,
    '--can-cu', 'author_grant', '--giay-phep', 'Bài thử', '--muc', 'read_online',
  ], { env: { ...process.env, DATABASE_URL: process.env.WORKER_DATABASE_URL, SECRETS_DIR: secrets, S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333' } });
  const object = JSON.parse(stdout).taiLieuSo;

  const course = insert(`INSERT INTO course.course (tenant_id, code, title) VALUES (${tenant}, 'A11Y101', '{"vi":"Học phần trợ năng"}')`);
  const section = insert(`INSERT INTO course.section (tenant_id, course_id, external_id, term, valid)
    VALUES (${tenant}, '${course}', 'A11Y101-1', '2026-1', '[2020-01-01,2100-01-01)')`);
  sql(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) VALUES (${tenant}, '${section}', '${reader}', 'student')`);
  sql(`INSERT INTO course.reading_item (tenant_id, course_id, requirement, instance_id, matched_by) VALUES (${tenant}, '${course}', 'required', '${instance}', 'librarian')`);
  sql(`INSERT INTO course.reading_item (tenant_id, course_id, requirement, citation, citation_key, position) VALUES (${tenant}, '${course}', 'recommended',
    '{"title":"Tài liệu chưa có trong kho","authors":["Nguyễn Văn A"],"year":2020,"publisher":null,"isbn":[]}', 'a11y', 1)`);

  const collection = insert(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES (${tenant}, 'a11y', '{"vi":"Bộ trợ năng"}')`);
  const target = insert(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES (${tenant}, '${collection}', 'bachelor', '{"vi":"Khoá luận trợ năng"}')`);
  const thesis = (name, state) => {
    const draft = state === 'draft';
    const of = insert(`INSERT INTO catalog.instance (tenant_id, kind, title) VALUES (${tenant}, 'thesis', '${name}')`);
    const metadata = { title: name, subtitle: null, language: 'vi', year: 2026, abstract: { vi: 'Tóm tắt khoá luận.', en: null }, keywords: ['trợ năng'], orgUnit: null, program: null };
    return insert(`INSERT INTO repository.submission (tenant_id, submitter_id, instance_id, collection_id, target_id, advisor_id, metadata, state, licence_agreed_at, submitted_at)
      VALUES (${tenant}, '${reader}', '${of}', '${collection}', '${target}', '${advisor}', '${JSON.stringify(metadata)}', '${state}', ${draft ? 'NULL, NULL' : 'now(), now()'})`);
  };
  const draft = thesis('Khoá luận đang soạn', 'draft');
  const waiting = thesis('Khoá luận chờ thư viện duyệt', 'library_review');

  const timThay = [];
  let soTrang = 0;
  const xem = async (page, trang, url, ready) => {
    const response = await page.goto(url);
    assert.equal(response?.status(), 200, `Trợ năng: ${trang} (${url}) trả về ${response?.status()}`);
    // Trang tài liệu tự thêm đoạn chữ vào cuối địa chỉ; chuyển sang trang khác (đăng nhập, trang chủ) thì hỏng.
    assert.ok(new URL(page.url()).pathname.startsWith(new URL(url).pathname), `Trợ năng: ${trang} bị chuyển tới ${page.url()}`);
    await (ready ? ready(page) : page.locator('h1').first().waitFor());
    timThay.push(...await quet(page, axe.source, trang));
    await shot(page, `tro-nang-${trang.replace(/[^\p{L}\p{N}]+/gu, '-')}`);
    soTrang++;
  };
  const signIn = async (page, base, code) => {
    idp.user = { sub: randomUUID(), code, amr: ['totp'] };
    await page.goto(`${base}/api/auth/login?ve=/`);
  };

  // Cổng bạn đọc: khách, rồi bạn đọc đã đăng nhập.
  const portal = `http://${web}:${webPort}`;
  const link = (page) => page.getByRole('link', { name: title }).first().waitFor();
  const guest = await open();
  await xem(guest, 'cổng/trang chủ', `${portal}/`);
  // Tự kiểm: cố ý chèn lỗi, axe phải bắt được, để "không có lỗi" bên dưới không phải do quét hỏng.
  await guest.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<main><img src="data:,"><p style="color:#ccc;background:#fff">chữ mờ</p></main>'));
  const caught = new Set((await quet(guest, axe.source, 'tự kiểm')).map((loi) => loi.rule));
  assert.ok(caught.has('image-alt') && caught.has('color-contrast'), `Trợ năng: axe không bắt được lỗi cố ý chèn, chỉ thấy ${[...caught]}`);
  await xem(guest, 'cổng/tìm kiếm', `${portal}/vi/tim-kiem`);
  // Tìm kiếm đi qua chỉ mục do worker nạp: chờ tới khi thấy tài liệu.
  const results = `${portal}/vi/tim-kiem?q=kiem+thu+tro+nang`;
  for (let i = 0; ; i++) {
    await guest.goto(results);
    if (await guest.getByRole('link', { name: title }).count()) break;
    assert.ok(i < 60, 'Trợ năng: không tìm thấy tài liệu thử');
    await guest.waitForTimeout(500);
  }
  await xem(guest, 'cổng/kết quả tìm', results, link);
  await xem(guest, 'cổng/tài liệu', `${portal}/vi/tai-lieu/${instance}`);
  const member = await open();
  await signIn(member, portal, 'SV-A11Y');
  await xem(member, 'cổng/trình đọc', `${portal}/vi/doc/${object}`, readerReady);
  await xem(member, 'cổng/tài khoản', `${portal}/tai-khoan`);
  await xem(member, 'cổng/học liệu', `${portal}/hoc-lieu`);
  await xem(member, 'cổng/trợ lý AI', `${portal}/tro-ly`);
  await xem(member, 'cổng/luận văn', `${portal}/tai-khoan/luan-van`);
  await xem(member, 'cổng/soạn luận văn', `${portal}/tai-khoan/luan-van/${draft}`);

  // Ứng dụng thủ thư: các trang chính, cộng mọi mục menu mà người đủ vai trò thấy (trang mới tự được quét).
  const base = `http://${admin}:${adminPort}`;
  const desk = await open();
  await signIn(desk, base, 'TT-A11Y');
  const pages = new Map(Object.entries({
    '/bien-muc': 'biểu ghi', '/bien-muc/moi': 'thêm biểu ghi', [`/bien-muc/${instance}`]: 'sửa biểu ghi', [`/bien-muc/${instance}/marc`]: 'MARC',
    '/bien-muc/nhap-marc': 'nhập MARC', '/bien-muc/nhap-bang-tinh': 'nhập bảng tính', '/bien-muc/bo-suu-tap': 'bộ sưu tập',
    '/quay': 'quầy mượn', '/quay/tra': 'quầy trả', '/quay/cho-lay': 'sách chờ lấy', '/quay/luat': 'luật mượn',
    '/hoc-lieu': 'học liệu', [`/hoc-lieu/${course}`]: 'học phần', '/hoc-lieu/nhap': 'nhập học phần',
    '/luan-van': 'luận văn', [`/luan-van/${waiting}`]: 'duyệt luận văn', '/tai-khoan-chua-khop': 'tài khoản chưa khớp',
    '/cau-hinh/phan-quyen': 'phân quyền', '/cau-hinh/dang-nhap': 'đăng nhập', '/cau-hinh/nhan-dien': 'nhận diện', '/cau-hinh/khoa': 'danh mục khoa',
  }));
  await desk.goto(`${base}/bien-muc`);
  const menu = await desk.locator('nav a[href^="/"]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  for (const path of menu) if (!pages.has(path)) pages.set(path, path);
  for (const [path, name] of pages) await xem(desk, `thủ thư/${name}`, `${base}${path}`);
  // Quầy khi đã mở một bạn đọc: trạng thái dùng nhiều nhất, có sách đang mượn và phí.
  await xem(desk, 'thủ thư/quầy có bạn đọc', `${base}/quay`, async (page) => {
    await page.getByRole('textbox').first().fill('SV-A11Y');
    await page.keyboard.press('Enter');
    await page.getByText('Bạn Đọc Trợ Năng').first().waitFor();
  });
  for (const page of [guest, member, desk]) await page.context().close();
  tat();
  sql(`DELETE FROM platform.feature WHERE tenant_id = ${tenant}`);
  for (const [key, enabled] of before) sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, '${key}', ${enabled})`);

  const { moi, het } = soSanh(timThay, danhSachNen);
  const dong = (loi) => `  ${loi.muc} ${loi.rule} @ ${loi.trang}: ${loi.phanTu}\n      ${loi.html}\n      ${loi.goiY}`;
  if (het.length) console.log(`Trợ năng: ${het.length} dòng nền không còn lỗi, nên xoá khỏi tests/a11y/nen.mjs:\n${het.map((n) => `  ${n.rule} @ ${n.trang}: ${n.phanTu}`).join('\n')}`);
  if (process.env.A11Y_CHI_TIET) writeFileSync(process.env.A11Y_CHI_TIET, JSON.stringify(timThay, null, 1));
  assert.equal(moi.length, 0, `Trợ năng: ${moi.length} lỗi mới (chưa có trong tests/a11y/nen.mjs):\n${moi.map(dong).join('\n')}`);
  console.log(`Trợ năng: quét ${soTrang} trang (menu thủ thư có ${menu.length} mục), không có lỗi mới (${timThay.length} phần tử lỗi có sẵn trong danh sách nền)`);
}
