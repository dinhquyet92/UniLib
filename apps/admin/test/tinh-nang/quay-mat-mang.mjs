// Quầy mượn trả khi mất mạng (docs/dac-ta/offline-desk.md, mục 9) bằng trình duyệt thật: cắt mạng giữa chừng, ghi 50 lượt,
// tải lại trang, nối lại; câu trả lời bị mất; cuốn đã có người khác mượn; Wi-Fi có trang đăng nhập; đổi thủ thư; tắt cờ.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { launch } from '../../../web/test/doc-online.mjs';

const code = (n) => `MM-${String(n).padStart(3, '0')}`;
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => code(from + i));

export default async function quayMatMang({ shot, admin, adminPort, slug, sql, idp }) {
  const origin = `http://${admin}:${adminPort}`;
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const person = (card) => `(SELECT id FROM iam.person WHERE tenant_id = ${tenant} AND external_id = '${card}')`;
  const item = (barcode) => `(SELECT id FROM catalog.item WHERE tenant_id = ${tenant} AND barcode = '${barcode}')`;
  const count = (text) => Number(sql(`SELECT count(*) FROM ${text}`).trim());
  const loansOf = (card) => count(`circulation.loan WHERE person_id = ${person(card)}`);
  const open = (barcode) => sql(`SELECT p.external_id FROM circulation.loan l JOIN iam.person p ON p.id = l.person_id
                                  WHERE l.item_id = ${item(barcode)} AND l.returned_at IS NULL`).trim();

  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'MM-TT1', 'Thủ thư ca sáng'), (${tenant}, 'MM-TT2', 'Thủ thư ca chiều'),
         (${tenant}, 'MM-A', 'Mạc Đang Mở'), (${tenant}, 'MM-B', 'Lý Quét Thẻ'), (${tenant}, 'MM-C', 'Trịnh Trả Sách'), (${tenant}, 'MM-D', 'Hồ Mượn Trước')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'circulation_desk' FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('MM-TT1', 'MM-TT2')`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid)
       SELECT tenant_id, id, 'guest', '[2020-01-01,2100-01-01)' FROM iam.person WHERE tenant_id = ${tenant} AND external_id IN ('MM-A', 'MM-B', 'MM-C', 'MM-D')`);
  sql(`INSERT INTO circulation.rule (tenant_id, affiliation, priority, max_loans, loan_days, max_renewals, fine_per_day)
       VALUES (${tenant}, 'guest', 900, 60, 14, 1, 1000)`);
  sql(`WITH book AS (INSERT INTO catalog.instance (tenant_id, kind, title, visibility)
                     SELECT ${tenant}, 'book', 'Sách mất mạng ' || n, 'staff' FROM generate_series(1, 70) n RETURNING id, title)
       INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
       SELECT ${tenant}, book.id, l.id, 'MM-' || lpad(split_part(title, ' ', 4), 3, '0')
         FROM book, iam.library l WHERE l.tenant_id = ${tenant} AND l.code = 'CS1'`);
  const lent = (barcodes, card, due = "now() + interval '7 days'") =>
    sql(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, checked_out_at, due_at, rule_snapshot)
         SELECT tenant_id, id, ${person(card)}, library_id, now() - interval '20 days', ${due}, '{"loanDays":14,"maxRenewals":1,"finePerDay":1000,"fineCap":null,"maxDebt":0,"maxLoans":60}'
           FROM catalog.item WHERE tenant_id = ${tenant} AND barcode IN (${barcodes.map((one) => `'${one}'`).join()})`);
  lent(range(41, 50), 'MM-C');
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'offline_desk', true)`);

  // Service worker chỉ chạy qua HTTPS; máy thử dùng HTTP nên bảo Chrome coi địa chỉ này là an toàn.
  const browser = await launch(`--unsafely-treat-insecure-origin-as-secure=${origin}`);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const desk = await context.newPage();
    desk.setDefaultTimeout(15_000);
    const signIn = async (card, sub) => {
      idp.user = { sub, code: card, amr: ['totp'] };
      await desk.goto(`${origin}/api/auth/login?ve=/quay`);
      await desk.getByRole('heading', { name: 'Mượn sách' }).waitFor();
    };
    const card = desk.getByLabel('Quét thẻ bạn đọc');
    const lend = desk.getByLabel('Quét sách để cho mượn');
    const back = desk.getByLabel('Quét sách được trả');
    const results = desk.getByRole('list', { name: 'Kết quả quét' }).getByRole('listitem');
    const scan = async (box, value) => { await box.fill(value); await box.press('Enter'); };
    const kept = (n) => desk.getByText(`${n} lượt đang giữ ở máy này.`).waitFor();
    const drained = () => desk.locator('.queue.waiting').waitFor({ state: 'detached', timeout: 60_000 });
    const row = (barcode) => desk.getByRole('listitem', { name: `Lượt ${barcode}`, exact: true });
    const first = randomUUID();
    await signIn('MM-TT1', first);
    await desk.waitForFunction(async () => (await navigator.serviceWorker.ready) && (await caches.match('/quay/mat-mang')) !== undefined);
    const saved = await desk.evaluate(async () => (await caches.match('/quay/mat-mang')).text());
    assert.ok(!saved.includes('Thủ thư ca sáng'), 'trang lưu trong máy có tên người');

    // Có mạng: như thường, không để lại gì trong máy
    await scan(card, 'MM-A');
    await desk.getByRole('heading', { name: 'Mạc Đang Mở' }).waitFor();
    await scan(lend, code(1));
    await desk.getByText('Đã cho mượn: Sách mất mạng 1,').waitFor();
    assert.equal(await desk.locator('.queue.waiting').count(), 0);

    // Máy chủ đã ghi mà câu trả lời bị mất: gửi lại không nhân đôi
    let lost = 0;
    const loseReplies = () => desk.route('**/api/quay/checkouts', async (route) => {
      // Bài thử tự gửi hộ nên không có bảng tên miền giả của Chrome: gọi thẳng địa chỉ máy.
      const reply = await route.fetch({ url: route.request().url().replace(admin, '127.0.0.1'), headers: { ...(await route.request().allHeaders()), host: `${admin}:${adminPort}` } });
      assert.equal(reply.status(), 201);
      lost += 1;
      await route.abort();
    });
    await loseReplies();
    await scan(lend, code(2));
    await results.filter({ hasText: code(2) }).getByText('Đã ghi vào máy này').waitFor();
    assert.equal(open(code(2)), 'MM-A');
    await desk.unroute('**/api/quay/checkouts');
    await desk.getByRole('button', { name: 'Đồng bộ ngay' }).click();
    await drained();
    assert.ok(lost > 0);
    assert.equal(loansOf('MM-A'), 2);
    assert.equal(count(`platform.audit_log WHERE tenant_id = ${tenant} AND action = 'circulation.loan.create' AND actor_id = ${person('MM-TT1')}`), 2);

    // Wi-Fi có trang đăng nhập trả 200 cho mọi địa chỉ: không được tưởng là đã ghi
    await desk.route('**/api/quay/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Đăng nhập Wi-Fi</h1>' }));
    await scan(lend, code(3));
    await results.filter({ hasText: code(3) }).getByText('Đã ghi vào máy này').waitFor();
    assert.equal(open(code(3)), '');
    await desk.unroute('**/api/quay/**');
    await desk.getByRole('button', { name: 'Đồng bộ ngay' }).click();
    await drained();
    assert.equal(open(code(3)), 'MM-A');
    console.log('Quầy mất mạng: mất câu trả lời hay gặp trang đăng nhập Wi-Fi thì vẫn ghi đúng một lần');

    // Cắt mạng giữa chừng, 50 lượt: 20 cho hồ sơ đang mở, tải lại trang, 20 theo mã thẻ, 10 trả
    await context.setOffline(true);
    for (const barcode of range(4, 23)) await scan(lend, barcode);
    await kept(20);
    await desk.reload();
    await desk.waitForURL('**/quay/mat-mang');
    await kept(20);
    await scan(card, 'MM-B');
    await desk.getByRole('heading', { name: 'Mã thẻ MM-B' }).waitFor();
    for (const barcode of range(21 + 3, 43 - 3)) await scan(lend, barcode);
    await scan(lend, code(51));
    await scan(lend, code(52));
    await scan(lend, code(53));
    await scan(lend, code(53)); // đầu đọc nhả hai lần
    await kept(40);
    await desk.getByRole('button', { name: 'Trả sách' }).click();
    for (const barcode of range(41, 50)) await scan(back, barcode);
    await kept(50);
    await shot(desk, 'mat-mang-quay');
    assert.equal(loansOf('MM-B'), 0);

    // Trong lúc đó, ở nơi còn mạng: một cuốn được người khác mượn, một cuốn sắp trả có người đặt
    lent([code(30)], 'MM-D');
    sql(`INSERT INTO circulation.hold (tenant_id, instance_id, person_id, pickup_library)
         SELECT tenant_id, instance_id, ${person('MM-D')}, library_id FROM catalog.item WHERE tenant_id = ${tenant} AND barcode = '${code(45)}'`);
    await context.setOffline(false);
    await desk.getByText('Đã đồng bộ xong 50 lượt').waitFor({ timeout: 60_000 });
    await desk.getByRole('heading', { name: 'Cần xử lý (2)' }).waitFor();
    assert.equal(loansOf('MM-A'), 23);
    assert.equal(loansOf('MM-B'), 19);
    assert.equal(count(`circulation.loan WHERE person_id = ${person('MM-C')} AND returned_at IS NOT NULL`), 10);
    assert.equal(open(code(30)), 'MM-D', 'lượt của người kia không được đổi');
    await row(code(30)).getByText('Cuốn này đang có người khác mượn').waitFor();
    await row(code(30)).getByText('Cho MM-B mượn').waitFor();
    await row(code(45)).getByText('Đặt riêng ra: giữ cho MM-D').waitFor();
    assert.equal(await desk.getByRole('button', { name: `Gửi lại ${code(45)}` }).count(), 0);
    await desk.goto(`${origin}/quay`); // danh sách nằm ở máy, sang trang nào cũng còn
    await desk.getByRole('heading', { name: 'Cần xử lý (2)' }).waitFor();
    await shot(desk, 'mat-mang-can-xu-ly');
    await desk.setViewportSize({ width: 390, height: 844 });
    assert.ok(await desk.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
    await desk.setViewportSize({ width: 1280, height: 900 });
    console.log('Quầy mất mạng: 50 lượt không mất, không nhân đôi; cuốn đã có người khác mượn hiện cho thủ thư');

    // Gửi lại khi chưa giải quyết thì vẫn bị từ chối; người kia trả rồi thì được
    const [again] = await Promise.all([desk.waitForResponse('**/api/quay/checkouts'), desk.getByRole('button', { name: `Gửi lại ${code(30)}` }).click()]);
    assert.equal(again.status(), 409);
    sql(`UPDATE circulation.loan SET returned_at = now(), outcome = 'returned' WHERE item_id = ${item(code(30))} AND returned_at IS NULL`);
    await desk.getByRole('button', { name: `Gửi lại ${code(30)}` }).click();
    await row(code(30)).waitFor({ state: 'detached' });
    await drained();
    assert.equal(open(code(30)), 'MM-B');
    await desk.getByRole('button', { name: `Đã xử lý ${code(45)}` }).click();
    await desk.getByRole('heading', { name: /^Cần xử lý/ }).waitFor({ state: 'detached' });

    // Trả hôm qua, hôm nay mới đồng bộ: khoản phạt phải hiện ra để xem lại
    lent([code(60)], 'MM-C', "now() - interval '3 days'");
    await context.setOffline(true);
    await desk.goto(`${origin}/quay/tra`);
    await desk.waitForURL('**/quay/mat-mang#tra');
    await scan(back, code(60));
    await kept(1);
    await desk.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('unilib-quay');
      request.onerror = reject;
      request.onsuccess = () => {
        const tx = request.result.transaction('slip', 'readwrite');
        tx.objectStore('slip').openCursor().onsuccess = ({ target: { result } }) => {
          result?.update({ ...result.value, at: new Date(Date.now() - 86_400_000).toISOString() });
        };
        tx.oncomplete = () => { request.result.close(); resolve(); };
      };
    }));
    await context.setOffline(false);
    await row(code(60)).getByText(/theo lúc đồng bộ, phạt \d/).waitFor();
    await desk.getByRole('button', { name: `Đã xử lý ${code(60)}` }).click();
    await row(code(60)).waitFor({ state: 'detached' });

    // Đổi thủ thư khi còn lượt chưa gửi: không gửi nhầm tên; gửi thay thì lượt chưa rõ kết quả phải có người xem
    await loseReplies();
    await desk.getByRole('button', { name: 'Mượn sách' }).click();
    await scan(card, 'MM-B');
    await scan(lend, code(61)); // máy chủ đã ghi, quầy không biết
    await results.filter({ hasText: code(61) }).getByText('Đã ghi vào máy này').waitFor();
    await context.setOffline(true);
    await desk.unroute('**/api/quay/checkouts');
    await scan(lend, code(62));
    await kept(2);
    await context.clearCookies();
    await context.setOffline(false);
    await desk.getByText('Phiên làm việc đã hết.').waitFor();
    await signIn('MM-TT2', randomUUID());
    await desk.getByText('2 lượt do Thủ thư ca sáng ghi chưa được gửi.').waitFor();
    assert.equal(open(code(62)), '');
    await desk.getByRole('button', { name: 'Đồng bộ thay Thủ thư ca sáng' }).click();
    await row(code(61)).getByText('Có thể đã tới máy chủ dưới tên Thủ thư ca sáng').waitFor();
    await drained();
    assert.equal(open(code(62)), 'MM-B');
    assert.equal(count(`circulation.loan WHERE item_id = ${item(code(61))}`), 1);
    assert.equal(count(`platform.audit_log WHERE tenant_id = ${tenant} AND action = 'circulation.loan.create' AND actor_id = ${person('MM-TT2')}`), 1);
    await desk.getByRole('button', { name: `Đã xử lý ${code(61)}` }).click();
    await row(code(61)).waitFor({ state: 'detached' });
    console.log('Quầy mất mạng: phạt vì đồng bộ muộn hiện ra; hết phiên, đổi thủ thư thì không gửi nhầm tên');

    // Máy chủ lỗi mãi ở một lượt: lượt đó sang "Cần xử lý", không chặn lượt sau
    await scan(card, 'MM-A');
    await desk.route('**/api/quay/checkouts', (route) => (route.request().postDataJSON().barcode === code(64)
      ? route.fulfill({ status: 500, json: { statusCode: 500, message: 'Internal server error' } }) : route.continue()));
    await scan(lend, code(64));
    await scan(lend, code(65));
    for (let i = 0; i < 8 && !(await row(code(64)).count()); i++) {
      await Promise.all([desk.waitForResponse('**/api/quay/checkouts'), desk.getByRole('button', { name: 'Đồng bộ ngay' }).click()]);
      await desk.waitForTimeout(100);
    }
    await row(code(64)).getByText('Máy chủ báo lỗi 5 lần cho lượt này').waitFor();
    await drained();
    assert.deepEqual([open(code(64)), open(code(65))], ['', 'MM-A']);
    await desk.unroute('**/api/quay/checkouts');
    await desk.getByRole('button', { name: `Gửi lại ${code(64)}` }).click();
    await row(code(64)).waitFor({ state: 'detached' });
    await drained();
    assert.equal(open(code(64)), 'MM-A');

    // Tắt cờ thì gỡ sạch, quầy chạy như cũ
    sql(`UPDATE platform.feature SET enabled = false WHERE tenant_id = ${tenant} AND key = 'offline_desk'`);
    await desk.goto(`${origin}/quay`);
    await desk.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration('/quay')) && !(await caches.has('unilib-quay-v1')));
    await scan(card, 'MM-A');
    await scan(lend, code(63));
    await desk.getByText('Đã cho mượn: Sách mất mạng 63,').waitFor();
  } finally {
    await browser.close();
    sql(`DELETE FROM circulation.rule WHERE tenant_id = ${tenant} AND affiliation = 'guest' AND priority = 900`);
  }
}
