// Tự phục vụ (docs/dac-ta/inventory.md) trọn chuỗi: quản lý mượn trả khai trạm trên màn hình, rồi cầu nối SIP2 thật (bản
// build) gọi API thật, do trạm giả lập điều khiển. Chưa thử với thiết bị thật.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../../../sip-bridge/dist/password.js';
import { SimStation } from '../../../sip-bridge/dist/simulator.js';

export default async function tuPhucVu({ open, shot, admin, adminPort, web, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TPV-QL', 'Vũ Quản Lý Trạm'), (${tenant}, 'TPV-1', 'Ngô Bạn Đọc Trạm')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'circulation_manager' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TPV-QL'`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid)
       SELECT tenant_id, id, 'undergraduate', '[2020-01-01,2100-01-01)' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TPV-1'`);
  // Luật riêng cho bài này, xoá ở cuối để không ảnh hưởng bài mượn trả chạy sau.
  const rule = sql(`INSERT INTO circulation.rule (tenant_id, priority, max_loans, loan_days, max_renewals, fine_per_day)
                    VALUES (${tenant}, 999, 5, 14, 1, 2000) RETURNING id`).trim();
  sql(`WITH book AS (INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES (${tenant}, 'book', 'Cơ học lượng tử', 'staff') RETURNING tenant_id, id)
       INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
       SELECT book.tenant_id, book.id, l.id, 'TPV-SACH-1' FROM book JOIN iam.library l ON l.tenant_id = book.tenant_id AND l.code = 'CS1'`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'TPV-QL', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/tu-phuc-vu`);
  await page.getByText('Tính năng “Tự phục vụ (SIP2)” đang tắt', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Thêm trạm' }).click();
  await page.getByText('Hãy chọn cơ sở đặt trạm').waitFor();
  await page.getByLabel('Tên trạm').fill('Trạm sảnh A');
  await page.getByLabel('Đặt ở cơ sở').selectOption({ label: 'Cơ sở chính' });
  await page.getByLabel('Client id').fill('tram-sanh-a');
  await page.getByRole('button', { name: 'Thêm trạm' }).click();
  const station = page.getByRole('region', { name: 'Trạm sảnh A' });
  await station.getByText('Chưa gọi lần nào.').waitFor();
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'self_service', true)`);
  await page.reload();
  assert.equal(await page.getByText('đang tắt, trạm chưa dùng được', { exact: false }).count(), 0);
  await shot(page, 'tu-phuc-vu');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');

  // Máy chủ cấp token giả, thay cho WSO2: chỉ phát token máy cho đúng client id và bí mật.
  const sso = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', async () => {
      if (request.headers.authorization !== `Basic ${Buffer.from('tram-sanh-a:bi-mat-tram').toString('base64')}`) return response.writeHead(401).end();
      const token = await idp.accessToken('tram-sanh-a', 'tram-sanh-a', { aut: 'APPLICATION', scope: 'sip:session' });
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: token, expires_in: 300 }));
    });
  });
  sso.listen(0, '127.0.0.1');
  await once(sso, 'listening');
  const folder = mkdtempSync(join(tmpdir(), 'sip-'));
  writeFileSync(join(folder, 'bi-mat'), 'bi-mat-tram\n');
  writeFileSync(join(folder, 'cau-hinh.json'), JSON.stringify({
    listen: { host: '127.0.0.1', port: 0 }, allow: ['127.0.0.1/32'], institution: 'TRUONG', allowHttp: true,
    api: { url: 'http://127.0.0.1:3999', host: web }, token: { url: `http://127.0.0.1:${sso.address().port}/token` },
    stations: [{ login: 'tram-a', passwordHash: await hashPassword('mat-khau-tram'), clientId: 'tram-sanh-a', auth: { method: 'client_secret_basic', secretFile: 'bi-mat' } }],
  }));
  const bridge = spawn(process.execPath, [fileURLToPath(new URL('../../../sip-bridge/dist/main.js', import.meta.url)), join(folder, 'cau-hinh.json')], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = await new Promise((resolve, reject) => {
      createInterface({ input: bridge.stdout }).on('line', (line) => line.startsWith('SIP2 nghe ở ') && resolve(Number(line.split(':').pop())));
      bridge.once('exit', (code) => reject(new Error(`Cầu nối SIP2 dừng sớm, mã ${code}`)));
    });
    const sim = await SimStation.connect({ host: '127.0.0.1', port });
    assert.equal((await sim.login('tram-a', 'mat-khau-tram')).ok, true);
    const patron = await sim.patron('TPV-1');
    assert.equal(patron.fields.AE, 'Ngô Bạn Đọc Trạm');
    assert.equal(patron.fields.BL, 'Y');
    assert.equal((await sim.item('TPV-SACH-1')).fields.AJ, 'Cơ học lượng tử');

    const lent = await sim.checkout('TPV-1', 'TPV-SACH-1');
    assert.equal(lent.ok, true, lent.raw);
    assert.match(lent.fields.AH, /^\d\d\/\d\d\/\d{4} \d\d:\d\d$/);
    // Gửi lại đúng tin đó: không mượn thêm.
    assert.equal((await sim.checkout('TPV-1', 'TPV-SACH-1')).ok, true);
    const open1 = () => sql(`SELECT count(*) FROM circulation.loan WHERE tenant_id = ${tenant} AND returned_at IS NULL
                              AND person_id = (SELECT id FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TPV-1')`).trim();
    assert.equal(open1(), '1');
    assert.equal((await sim.renew('TPV-1', 'TPV-SACH-1')).ok, true);
    const back = await sim.checkin('TPV-SACH-1');
    assert.equal(back.ok, true, back.raw);
    assert.equal(back.fields.AA, undefined);
    assert.equal(open1(), '0');
    const unknown = await sim.checkout('KHONG-CO', 'TPV-SACH-1');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.fields.AF, 'Không có mã bạn đọc này');
    sim.close();
  } finally {
    bridge.kill();
    sso.close();
    rmSync(folder, { recursive: true, force: true });
  }

  await page.reload();
  await station.getByText('Gọi gần nhất khoảng', { exact: false }).waitFor();
  await station.getByRole('button', { name: 'Tắt' }).click();
  await station.getByText('Đang tắt').waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await station.getByRole('button', { name: 'Xoá' }).click();
  await page.getByText('Chưa có trạm nào.').waitFor();
  sql(`DELETE FROM circulation.rule WHERE id = '${rule}'`);
  await page.context().close();
  console.log('Tự phục vụ: khai trạm, cầu nối SIP2 thật đăng nhập, tra bạn đọc và sách, mượn, gia hạn, trả qua trạm giả lập');
}
