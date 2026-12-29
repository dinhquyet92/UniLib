// Yêu cầu bản sao (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md) bằng trình duyệt thật: bạn đọc gửi yêu cầu, thủ thư từ chối,
// gửi lại, thủ thư duyệt, bạn đọc tải được PDF, thủ thư thu hồi. Trước khi duyệt không phản hồi nào có PDF.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import axe from 'axe-core';
import { makePdf } from '../../../api/test/pdf.mjs';
import { quet } from '../../../../tests/a11y/kiem-tra.mjs';

export default async function yeuCauBanSao({ open, shot, web, webPort, admin, adminPort, slug, sql, idp, secrets }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const title = 'Địa chất vùng ven biển chưa mở';
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES
         (${tenant}, 'YCBS-QL', 'Lê Giữ Kho Số'), (${tenant}, 'YCBS-1', 'Đinh Xin Bản Sao')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, 'repository_manager' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'YCBS-QL'`);
  const instance = randomUUID();
  sql(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES (${tenant}, '${instance}', 'thesis', '${title}', 'public', now())`);
  const file = join(secrets, 'ban-sao.pdf');
  writeFileSync(file, makePdf({ pages: 2 }));
  const { stdout } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../../../api/dist/ingest.js', import.meta.url)), '--truong', slug, '--bieu-ghi', instance, '--tep', file,
    '--can-cu', 'author_grant', '--giay-phep', 'Bài thử bản sao', '--muc', 'open', '--tai-ve', '--embargo', '2099-01-01',
  ], { env: { ...process.env, DATABASE_URL: process.env.WORKER_DATABASE_URL, SECRETS_DIR: secrets, S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333' } });
  assert.ok(JSON.parse(stdout).taiLieuSo);

  const portal = `http://${web}:${webPort}`;
  const office = `http://${admin}:${adminPort}`;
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
  const accessible = async (page, name) => {
    const found = await quet(page, axe.source, name);
    assert.equal(found.length, 0, `Trợ năng, ${name}: ${JSON.stringify(found, null, 1)}`);
  };
  const address = `${portal}/vi/tai-lieu/${instance}`;
  const block = (page) => page.getByRole('region', { name: 'Yêu cầu bản sao', exact: true });

  // Cờ tắt: không có nút, hộp thư báo rõ.
  const reader = await enter('YCBS-1', `${portal}/api/auth/login?ve=/vi/tai-lieu/${instance}`);
  await reader.getByRole('heading', { name: title }).waitFor();
  assert.equal(await block(reader).count(), 0, 'cờ tắt mà vẫn có nút');
  const manager = await enter('YCBS-QL', `${office}/api/auth/login?ve=/yeu-cau-ban-sao`);
  await manager.getByText('Trường chưa bật tính năng này').waitFor();
  await manager.getByText('Không có yêu cầu đang chờ.').waitFor();
  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'request_copy', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`);

  const guest = await open();
  await guest.goto(address);
  await block(guest).getByRole('link', { name: /^Đăng nhập để yêu cầu/ }).waitFor();
  await guest.context().close();

  const leaked = [];
  reader.on('response', (response) => { if (/pdf/i.test(response.headers()['content-type'] ?? '')) leaked.push(response.url()); });
  const ask = async (reason) => {
    await reader.goto(address);
    await block(reader).locator('summary').click();
    await block(reader).getByLabel('Bạn cần bản sao để làm gì?').fill(reason);
    await block(reader).getByRole('button', { name: 'Gửi yêu cầu' }).click();
    await block(reader).getByText(/^Đã gửi yêu cầu\./).waitFor();
    await block(reader).getByText(/^Đã gửi ngày .*đang chờ/).waitFor();
    assert.equal(await block(reader).locator('summary').count(), 0, 'đang chờ mà vẫn gửi thêm được');
  };
  await reader.goto(address);
  await block(reader).locator('summary').click();
  await accessible(reader, 'cổng/yêu cầu bản sao');
  await fits(reader, 'ban-sao-gui-dien-thoai');
  await ask('Làm luận văn về xói lở bờ biển');
  await shot(reader, 'ban-sao-da-gui');

  // Từ chối: bắt buộc có lý do, bạn đọc thấy lý do và gửi lại được.
  const row = manager.getByRole('listitem').filter({ hasText: 'Đinh Xin Bản Sao' });
  await manager.reload();
  await row.getByText('Lý do: Làm luận văn về xói lở bờ biển').waitFor();
  await row.getByText('Tài liệu mở từ 01/01/2099').waitFor();
  await row.getByRole('button', { name: /^Từ chối/ }).click();
  await row.getByRole('button', { name: 'Gửi lời từ chối' }).click();
  await row.getByText('Hãy ghi lý do từ chối, bạn đọc sẽ thấy').waitFor();
  await row.getByLabel('Lý do từ chối').fill('Hãy nói rõ hơn phần bạn cần');
  await accessible(manager, 'thủ thư/từ chối bản sao');
  await row.getByRole('button', { name: 'Gửi lời từ chối' }).click();
  await manager.getByText('Không có yêu cầu đang chờ.').waitFor();
  await reader.goto(address);
  await block(reader).getByText(/Hãy nói rõ hơn phần bạn cần/).waitFor();
  await ask('Cần bản đồ ở chương 2');

  // Duyệt một lần tải.
  await manager.reload();
  await row.getByRole('button', { name: /^Duyệt/ }).click();
  await row.getByLabel('Tải được trong (ngày)').fill('0');
  await row.getByRole('button', { name: 'Duyệt và báo bạn đọc' }).click();
  await row.getByText('Hãy nhập số từ 1 đến 90').waitFor();
  await row.getByLabel('Tải được trong (ngày)').fill('7');
  await row.getByLabel('Số lần tải tối đa').fill('2');
  await accessible(manager, 'thủ thư/duyệt bản sao');
  await fits(manager, 'ban-sao-duyet-dien-thoai');
  await shot(manager, 'ban-sao-duyet');
  await row.getByRole('button', { name: 'Duyệt và báo bạn đọc' }).click();
  await manager.getByText('Không có yêu cầu đang chờ.').waitFor();
  assert.deepEqual(leaked, [], 'có PDF tới trình duyệt trước khi tải');

  const download = async (place, left) => {
    const [saved] = await Promise.all([reader.waitForEvent('download'), place.getByRole('button', { name: /^Tải bản sao/ }).click()]);
    assert.equal(readFileSync(await saved.path()).subarray(0, 5).toString(), '%PDF-');
    await place.getByText(left).waitFor();
  };
  await reader.goto(address);
  await block(reader).getByText(/còn 2 lần/).waitFor();
  await shot(reader, 'ban-sao-da-duyet');
  await download(block(reader), /còn 1 lần/);

  // Trang tài khoản có cùng nút; thu hồi rồi thì trang đang mở bấm tải bị từ chối.
  await reader.goto(`${portal}/tai-khoan`);
  const mine = reader.getByRole('region', { name: 'Yêu cầu bản sao của tôi' });
  await mine.getByText('Lý do: Hãy nói rõ hơn phần bạn cần').waitFor();
  await accessible(reader, 'cổng/tài khoản có bản sao');
  await fits(reader, 'ban-sao-tai-khoan-dien-thoai');
  await manager.goto(`${office}/yeu-cau-ban-sao?state=approved`);
  manager.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: /^Thu hồi/ }).click();
  await manager.getByText('Không có bản sao nào đang tải được.').waitFor();
  await mine.getByRole('button', { name: /^Tải bản sao/ }).click();
  await mine.getByText(/đã hết hạn, hết lượt tải hoặc đã bị thu hồi/).waitFor();
  await reader.reload();
  await mine.getByText('Thư viện đã thu hồi').waitFor();

  sql(`DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'request_copy'`);
  for (const page of [reader, manager]) await page.context().close();
  console.log('Yêu cầu bản sao: gửi, từ chối, gửi lại, duyệt, tải PDF, thu hồi; không có PDF nào tới trình duyệt trước khi duyệt');
}
