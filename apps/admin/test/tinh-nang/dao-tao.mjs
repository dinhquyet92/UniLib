// Đồng bộ Quản lý đào tạo (docs/dac-ta/sis.md, mục 7) bằng trình duyệt thật: nhập tệp người học, cầu dao, duyệt lần bị chặn,
// khai hệ thống được hỏi không nợ. Hỏi bằng token máy thì kiểm ở apps/api/test/machine.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const HEADER = 'ma_so,ho_ten,loai,khoa,email,trang_thai,tu_ngay,den_ngay';
const people = (n) => Array.from({ length: n }, (_, i) => `DT-${100 + i},Người Học ${i},dai_hoc,CNTT,,,,`);

export default async function daoTao({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const status = (code) => sql(`SELECT status FROM iam.person WHERE tenant_id = ${tenant} AND external_id = '${code}'`).trim();
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name, source) VALUES (${tenant}, 'DT-QL', 'Hồ Phụ Trách Đồng Bộ', 'local')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, 'sis_admin' FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'DT-QL'`);
  const page = await open();
  idp.user = { sub: randomUUID(), code: 'DT-QL', amr: ['totp'] };
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=/`);
  await page.waitForURL(/\/dao-tao$/);
  const choose = (...rows) => page.getByLabel('Chọn tệp CSV').setInputFiles({ name: 'nguoi-hoc.csv', mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...rows].join('\r\n')) });
  const run = page.getByRole('button', { name: 'Nhập tệp này' });

  await choose(...people(60), 'DT-X,Sai Loại,khong_ro,,,,,');
  await page.getByRole('heading', { name: 'Xem trước 61 dòng' }).waitFor();
  await page.getByText('Loại “khong_ro” không hợp lệ', { exact: false }).waitFor();
  await shot(page, 'dao-tao-xem-truoc');
  assert.equal(status('DT-100'), '');
  await run.click();
  await page.getByText('Đã nhập: 60 dòng mới', { exact: false }).waitFor();
  assert.equal(status('DT-100'), 'active');
  await page.getByRole('heading', { name: 'nguoi-hoc.csv' }).waitFor();

  // Vẫn tệp thiếu người: không phải danh sách đầy đủ thì không ai bị khoá; tích ô thì cầu dao bật. Không nhập, vì trường này
  // còn được các bài thử khác dùng.
  await choose(...people(10));
  await page.getByText('Mọi dòng đều không đổi so với hiện tại.').waitFor();
  assert.ok(await run.isDisabled());
  await page.getByLabel('Đây là danh sách đầy đủ', { exact: false }).check();
  await page.getByRole('heading', { name: 'Lần nhập này cho nhiều người ngừng hoạt động' }).waitFor();
  assert.ok(await run.isDisabled());
  await page.getByLabel('Tôi đã kiểm tra, danh sách này đúng').check();
  assert.ok(await run.isEnabled());
  await shot(page, 'dao-tao-cau-dao');

  // Lần tự động bị chặn: duyệt ở đây, worker nhập sau (bài thử của worker ở apps/api/test/sis.test.ts)
  sql(`INSERT INTO sis.run (tenant_id, kind, source, name, version, status, summary, problems)
       VALUES (${tenant}, 'people', 'folder', 'people-full.csv', 'x', 'blocked', '{"stopped":50,"active":60}', '{"Sẽ ngừng hoạt động: DT-110 Người Học 10"}')`);
  await page.reload();
  await page.getByText('Chưa ghi gì: 50 trên 60 người sẽ ngừng hoạt động.').waitFor();
  await shot(page, 'dao-tao');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Vẫn nhập' }).click();
  await page.getByText('Đã duyệt “people-full.csv”.', { exact: false }).waitFor();
  await page.getByText('Hồ Phụ Trách Đồng Bộ đã duyệt', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Vẫn nhập' }).count(), 0);

  await page.getByRole('link', { name: 'Hỏi không nợ' }).click();
  await page.getByText('Chưa có hệ thống nào.').waitFor();
  await page.getByRole('button', { name: 'Thêm hệ thống' }).click();
  await page.getByText('Hãy nhập client id, không có khoảng trắng').waitFor();
  await page.getByLabel('Tên hệ thống').fill('Phần mềm đào tạo');
  await page.getByLabel('Client id').fill('qldt-m2m');
  await page.getByRole('button', { name: 'Thêm hệ thống' }).click();
  const client = page.getByRole('region', { name: 'Phần mềm đào tạo' });
  await client.getByText('Chưa hỏi lần nào.').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'tràn ngang trên điện thoại');
  await shot(page, 'dao-tao-ket-noi');
  await client.getByRole('button', { name: 'Tắt' }).click();
  await client.getByText('Đang tắt').waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await client.getByRole('button', { name: 'Xoá' }).click();
  await page.getByText('Chưa có hệ thống nào.').waitFor();
  await page.context().close();
  console.log('Đồng bộ đào tạo: xem trước rồi nhập tệp người học, cầu dao, duyệt lần bị chặn, khai và gỡ hệ thống được hỏi không nợ');
}
