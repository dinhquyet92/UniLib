// Cấu hình SUSHI (docs/dac-ta/bao-quan-thong-ke.md, mục 4) bằng trình duyệt thật: cờ tắt, tạo khoá, trùng mã, khoá dùng được ở máy
// chủ SUSHI, tắt rồi thu hồi thì hết dùng được.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';

export default async function sushi({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'SU-PT', 'Lê Số Liệu')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'analyst' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'SU-PT'`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'SU-PT', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/thong-ke/sushi`);
  await page.waitForURL(/\/thong-ke\/sushi/);
  await page.getByText('Tính năng Máy chủ SUSHI đang tắt').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Tạo khoá' }).count(), 0);

  sql(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES (${tenant}, 'sushi', true)`);
  await page.reload();
  await page.getByRole('heading', { name: 'Chưa cấp khoá nào' }).waitFor();
  await page.getByRole('button', { name: 'Tạo khoá' }).click();
  await page.getByText('Hãy nhập tên bên thu thập').waitFor();
  const fill = async (name, customer) => {
    await page.getByLabel('Tên bên thu thập').fill(name);
    await page.getByLabel('customer_id').fill(customer);
    await page.getByLabel('requestor_id').fill('ben-1');
    await page.getByRole('button', { name: 'Tạo khoá' }).click();
  };
  await fill('Hệ thống thống kê', 'kho-1');
  const key = await page.getByTestId('khoa').innerText();
  assert.match(key, /^[\w-]{43}$/);
  const row = page.getByRole('table', { name: 'Khoá SUSHI đã cấp' }).getByRole('row', { name: /Hệ thống thống kê/ });
  await row.getByText(`…${key.slice(-4)}`).waitFor();
  await shot(page, 'sushi-khoa-moi');
  await page.getByRole('button', { name: 'Tôi đã lưu khoá' }).click();
  await page.reload();
  await row.waitFor();
  assert.equal((await page.content()).includes(key), false);
  await fill('Bên khác', 'kho-1');
  await page.getByText('customer_id này đã cấp cho bên khác').waitFor();

  const host = sql(`SELECT domain FROM tenancy.domain WHERE tenant_id = ${tenant} ORDER BY app = 'repo' DESC LIMIT 1`).trim();
  const members = () => new Promise((resolve, reject) => {
    request(new URL(`/v1/sushi/r51/members?customer_id=kho-1&requestor_id=ben-1&api_key=${key}`, process.env.API_URL), { headers: { host } }, (reply) => {
      reply.resume().on('end', () => resolve(reply.statusCode));
    }).on('error', reject).end();
  });
  assert.equal(await members(), 200);
  await page.getByRole('button', { name: 'Tắt Hệ thống thống kê' }).click();
  await page.getByText('Đã tắt khoá của “Hệ thống thống kê”.').waitFor();
  assert.equal(await members(), 401);
  await page.getByRole('button', { name: 'Bật Hệ thống thống kê' }).click();
  await page.getByText('Đã bật khoá của “Hệ thống thống kê”.').waitFor();
  assert.equal(await members(), 200);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'sushi-dien-thoai');
  await page.setViewportSize({ width: 1280, height: 900 });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Thu hồi Hệ thống thống kê' }).click();
  await page.getByRole('heading', { name: 'Chưa cấp khoá nào' }).waitFor();
  assert.equal(await members(), 401);
  await page.context().close();
  sql(`DELETE FROM platform.feature WHERE tenant_id = ${tenant} AND key = 'sushi'`);
  console.log('SUSHI: tạo khoá hiện một lần, trùng mã bị chặn, tắt và thu hồi có hiệu lực ngay');
}
