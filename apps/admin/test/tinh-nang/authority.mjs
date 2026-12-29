// Tên chuẩn và gộp tên trùng (docs/dac-ta/ill-nhan-authority.md, mục 3.3) bằng trình duyệt thật: thêm tên, nối trong biểu mẫu biên mục,
// gộp hai cách viết của một đề mục có xem trước, rồi hoàn tác và mọi thứ trở lại như cũ.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export default async function tenChuan({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  const base = `http://${admin}:${adminPort}`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'TC-1', 'Vũ Tên Chuẩn')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role)
       SELECT tenant_id, id, unnest(ARRAY['cataloger','authority_manager']) FROM iam.person WHERE tenant_id = ${tenant} AND external_id = 'TC-1'`);
  const page = await open();
  idp.user = { sub: randomUUID(), code: 'TC-1', amr: ['totp'] };
  await page.goto(`${base}/api/auth/login?ve=/authority/moi`);

  await page.getByLabel('Tên chuẩn (bắt buộc)').fill('Đỗ Văn Nối');
  await page.getByLabel('Tên khác').fill('Đỗ V. Nối\nDo Van Noi');
  await page.getByRole('button', { name: 'Lưu' }).click();
  await page.waitForURL(/\/authority\/[0-9a-f-]{36}$/);
  const author = page.url().split('/').at(-1);

  // Trùng tên thì hỏi lại, không tự lưu.
  await page.goto(`${base}/authority/moi`);
  await page.getByLabel('Tên chuẩn (bắt buộc)').fill('Đỗ Văn Nối');
  await page.getByRole('button', { name: 'Lưu' }).click();
  await page.getByRole('link', { name: 'Mở “Đỗ Văn Nối”' }).waitFor();
  await page.getByRole('button', { name: 'Không phải, vẫn lưu' }).waitFor();

  const catalogue = async (title, subject, name) => {
    await page.goto(`${base}/bien-muc/moi`);
    await page.getByLabel('Nhan đề (bắt buộc)').fill(title);
    if (name) {
      if (await page.getByLabel('Họ tên người 1').count() === 0) await page.locator('#them-nguoi').click();
      await page.getByLabel('Họ tên người 1').fill(name);
      const hit = page.getByRole('list', { name: `Tên chuẩn cho ${name}` }).getByRole('button', { name: /^Đỗ Văn Nối/ });
      await hit.waitFor();
      await shot(page, 'authority-goi-y');
      await hit.click();
      await page.getByText('Đã nối tên chuẩn:').waitFor();
    }
    await page.getByLabel('Chủ đề', { exact: true }).fill(subject);
    await page.getByLabel('Chủ đề', { exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Lưu nháp' }).click();
    await page.waitForURL(/\/bien-muc\/[0-9a-f-]{36}$/);
    return page.url().split('/').at(-1);
  };
  const one = await catalogue('Bản đồ địa chất thử', 'Địa kỹ thuật thử', 'Do Van Noi');
  const linked = () => sql(`SELECT display_name || '|' || coalesce(authority_id::text, '') FROM catalog.contribution WHERE instance_id = '${one}'`).trim();
  assert.equal(linked(), `Do Van Noi|${author}`);
  await page.goto(`${base}/bien-muc/${one}`);
  await page.getByRole('link', { name: 'Đỗ Văn Nối' }).waitFor();
  await page.getByRole('button', { name: /^Bỏ nối/ }).click();
  await page.getByRole('list', { name: 'Tên chuẩn cho Do Van Noi' }).waitFor();
  await page.goto(`${base}/authority/${author}`);
  await page.getByRole('link', { name: 'Bản đồ địa chất thử' }).waitFor();
  await shot(page, 'authority-chi-tiet');

  const two = await catalogue('Giáo trình nền móng thử', 'Dia ky thuat thu');
  const subjects = () => sql(`SELECT i.title || '=' || a.label FROM catalog.instance_subject s JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
     JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id) WHERE i.id IN ('${one}', '${two}') ORDER BY 1`).trim();
  const before = subjects();
  await page.goto(`${base}/authority/gop`);
  const group = page.getByRole('region', { name: /^Nhóm (Địa kỹ thuật thử|Dia ky thuat thu)$/ });
  await group.getByLabel('Tên sẽ mất').selectOption({ label: 'Dia ky thuat thu (1 tài liệu)' });
  await group.getByLabel('Tên giữ lại').selectOption({ label: 'Địa kỹ thuật thử (1 tài liệu)' });
  await shot(page, 'authority-nghi-trung');
  await group.getByRole('button', { name: 'Xem trước' }).click();
  await page.getByText('Giáo trình nền móng thử').waitFor();
  await shot(page, 'authority-xem-truoc');
  const confirm = page.getByLabel('Gõ lại số tài liệu bị đổi', { exact: false });
  await confirm.fill('7');
  await page.getByRole('button', { name: 'Gộp', exact: true }).click();
  await page.getByText('Số chưa khớp', { exact: false }).waitFor();
  assert.equal(subjects(), before);
  await confirm.fill('1');
  await page.getByRole('button', { name: 'Gộp', exact: true }).click();
  await page.getByText('Đã gộp “Dia ky thuat thu” vào “Địa kỹ thuật thử”.', { exact: false }).waitFor();
  assert.equal(subjects(), 'Bản đồ địa chất thử=Địa kỹ thuật thử\nGiáo trình nền móng thử=Địa kỹ thuật thử');

  await page.getByRole('link', { name: 'Các lần gộp, hoàn tác' }).click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: /^Hoàn tác gộp Dia ky thuat thu/ }).click();
  await page.getByText('Mọi tài liệu đã trở về tên cũ.').waitFor();
  await page.getByText('Đã hoàn tác', { exact: true }).waitFor();
  await shot(page, 'authority-da-gop');
  assert.equal(subjects(), before);

  await page.goto(`${base}/authority/gop?xem=chon-tay`);
  await page.getByLabel('Loại').selectOption('subject');
  await page.getByLabel('Tên sẽ mất').fill('dia ky thuat');
  await page.getByRole('list', { name: 'Tên tìm thấy' }).getByRole('button').first().waitFor();
  await shot(page, 'authority-chon-tay');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/authority', `/authority/${author}`, '/authority/gop', '/authority/gop?xem=da-gop', `/bien-muc/${one}`]) {
    await page.goto(base + path);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${path} tràn ngang trên điện thoại`);
  }
  await shot(page, 'authority-dien-thoai');
  await page.context().close();
  console.log('Tên chuẩn: thêm, nối trong biểu ghi, gộp đề mục có xem trước và hoàn tác trả lại đúng như cũ');
}
