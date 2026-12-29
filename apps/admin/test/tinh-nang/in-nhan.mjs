// In nhãn và thẻ (docs/dac-ta/ill-nhan-authority.md, mục 3.2, 8) bằng trình duyệt thật: lấy danh sách, xem trước, in ra PDF
// bằng Chromium rồi đo vị trí ô trong dung sai 0,5 mm; trang thử lề, vị trí bắt đầu, lưu lựa chọn, mã vạch dài và mã có dấu.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PX_PER_MM = 96 / 25.4;
const has = (command) => { try { execFileSync('which', [command], { stdio: 'ignore' }); return true; } catch { return false; } };

/** Toạ độ (mm) của điểm đen đầu tiên theo hàng và theo cột trong ảnh PGM (P5) quét ở `dpi`. */
function firstDark(pgm, dpi) {
  let at = 0;
  const token = () => {
    while (/\s/.test(String.fromCharCode(pgm[at]))) at++;
    const start = at;
    while (!/\s/.test(String.fromCharCode(pgm[at]))) at++;
    return pgm.subarray(start, at).toString();
  };
  token();
  const [w, h] = [Number(token()), Number(token())];
  token();
  at++;
  let [minX, minY] = [w, h];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pgm[at + y * w + x] < 100) { minX = Math.min(minX, x); minY = Math.min(minY, y); }
  return { left: (minX / dpi) * 25.4, top: (minY / dpi) * 25.4 };
}

export default async function inNhan({ open, shot, admin, adminPort, slug, sql, idp }) {
  const tenant = `(SELECT id FROM tenancy.tenant WHERE slug = '${slug}')`;
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'NH-QT', 'Hà Thủ Quầy')`);
  sql(`INSERT INTO iam.role_grant (tenant_id, person_id, role) SELECT tenant_id, id, r FROM iam.person, (VALUES ('cataloger'), ('circulation_desk')) g(r)
        WHERE tenant_id = ${tenant} AND external_id = 'NH-QT'`);
  sql(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES (${tenant}, 'SV-NHAN1', 'Lê Thẻ Mẫu')`);
  sql(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) SELECT tenant_id, id, 'undergraduate', daterange(current_date - 30, '2030-09-01') FROM iam.person
        WHERE tenant_id = ${tenant} AND external_id = 'SV-NHAN1'`);
  const book = sql(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES (${tenant}, 'book', 'Cấu trúc dữ liệu và giải thuật', 'staff') RETURNING id`).trim().split('\n')[0];
  sql(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, call_number, shelf)
       SELECT ${tenant}, '${book}', l.id, c.barcode, c.call, 'NH-01' FROM iam.library l,
         (VALUES ('NH-0001', '005.1 NGU'), ('NH-0002', '005.1 NGU'), ('NH-0003', '005.7 TRA'), ('NH-CÓ-DẤU', '005.7 TRA'),
                 ('NH-' || repeat('9', 60), '005.7 DAI')) c(barcode, call)
        WHERE l.tenant_id = ${tenant} AND l.code = 'CS1'`);

  const page = await open();
  idp.user = { sub: randomUUID(), code: 'NH-QT', amr: ['totp'] };
  const ids = sql(`SELECT string_agg(id::text, ',' ORDER BY barcode) FROM catalog.item WHERE instance_id = '${book}' AND barcode !~ '9{9}' AND barcode !~ 'DẤU'`).trim();
  await page.goto(`http://${admin}:${adminPort}/api/auth/login?ve=${encodeURIComponent(`/in-nhan?ids=${ids}`)}`);
  await page.waitForURL(/\/in-nhan\?ids=/);

  // Từ trang biểu ghi sang: lấy luôn ba bản, mẫu nhãn gáy 30×40
  await page.getByText('3 nhãn, 3 trang.').waitFor();
  await page.getByLabel('Mẫu').selectOption('spine-30x40');
  assert.equal(await page.locator('section[aria-label^="Trang"]').count(), 3);
  const box = await page.locator('section[aria-label="Trang 1"] > div').first().boundingBox();
  const zoom = 1; // mặc định của ô "Xem trước"
  assert.ok(Math.abs(box.width / zoom / PX_PER_MM - 30) < 0.5 && Math.abs(box.height / zoom / PX_PER_MM - 40) < 0.5, 'ô xem trước đúng tỷ lệ 30×40 mm');
  await shot(page, 'in-nhan-gay');

  // Tờ A4 65 ô, bắt đầu ở ô 64: nhãn thứ ba tràn sang tờ hai
  await page.getByLabel('Mẫu').selectOption('a4-65');
  await page.getByLabel('Bắt đầu ở ô số').fill('64');
  await page.getByText('3 nhãn, 2 trang.').waitFor();
  await shot(page, 'in-nhan-a4');
  // Lựa chọn được nhớ sau khi tải lại
  await page.reload();
  await page.getByText('3 nhãn, 2 trang.').waitFor();
  assert.equal(await page.getByLabel('Mẫu').inputValue(), 'a4-65');

  // In ra PDF: đúng khổ A4, hai trang, và trang thử lề nằm đúng chỗ
  await page.emulateMedia({ media: 'print' });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  const dir = mkdtempSync(join(tmpdir(), 'in-nhan-'));
  const file = join(dir, 'nhan.pdf');
  writeFileSync(file, pdf);
  if (process.env.SHOTS_DIR) writeFileSync(join(process.env.SHOTS_DIR, 'nhan.pdf'), pdf);
  if (has('pdfinfo')) {
    const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
    assert.match(info, /Pages:\s+2\b/);
    assert.match(info, /Page size:.*\(A4\)/);
  }

  await page.getByLabel('Lệch ngang (mm)').fill('1.5');
  await page.getByLabel('Lệch dọc (mm)').fill('-0.5');
  await page.getByRole('button', { name: 'Trang thử lề' }).click();
  await page.getByText('Trang thử lề: chỉ có viền ô đầu và ô cuối.', { exact: false }).waitFor();
  assert.equal(await page.locator('section[aria-label^="Trang"]').count(), 1);
  await page.emulateMedia({ media: 'print' });
  const test = join(dir, 'le.pdf');
  writeFileSync(test, await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  await page.emulateMedia({ media: 'screen' });
  if (has('pdftoppm')) {
    execFileSync('pdftoppm', ['-r', '300', '-gray', '-f', '1', '-l', '1', test, join(dir, 'le')]);
    const { readdirSync } = await import('node:fs');
    const png = readdirSync(dir).find((name) => /^le-.*\.pgm$/.test(name));
    assert.ok(png, 'pdftoppm không ra ảnh');
    const { left, top } = firstDark(readFileSync(join(dir, png)), 300);
    // Ô đầu của a4-65 cách mép trái 4,67 và mép trên 10,7 mm, cộng độ lệch 1,5 và -0,5.
    assert.ok(Math.abs(left - (4.67 + 1.5)) < 0.5, `lề trái ${left.toFixed(2)} mm`);
    assert.ok(Math.abs(top - (10.7 - 0.5)) < 0.5, `lề trên ${top.toFixed(2)} mm`);
  }
  await shot(page, 'in-nhan-thu-le');
  await page.getByRole('button', { name: 'Quay lại xem nhãn' }).click();

  // Danh sách mã vạch: mã có dấu bị bỏ và nói rõ, mã không có thì báo, mã quá dài vẫn nằm trong ô
  await page.getByRole('radio', { name: 'Dán danh sách mã vạch' }).check();
  await page.getByLabel('Mã vạch, mỗi dòng một bản').fill(`NH-0001\nNH-CÓ-DẤU\nNH-${'9'.repeat(60)}\nKHONG-CO`);
  await page.getByRole('button', { name: 'Lấy danh sách' }).click();
  await page.getByText('không mã hoá được (chữ có dấu), nên bỏ qua 1: NH-CÓ-DẤU').waitFor();
  await page.getByText('Không có trong kho', { exact: false }).waitFor();
  await page.getByText('Mã vạch dài, vạch sẽ rất mảnh', { exact: false }).waitFor();
  const cells = page.locator('section[aria-label="Trang 1"] > div[data-used]');
  assert.equal(await cells.count(), 2);
  for (const cell of await cells.all()) {
    const outer = await cell.boundingBox();
    for (const svg of await cell.locator('svg').all()) {
      const inner = await svg.boundingBox();
      assert.ok(inner.x >= outer.x - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5, 'mã vạch tràn ô');
    }
  }

  // Thẻ bạn đọc CR80
  await page.getByRole('button', { name: 'Thẻ bạn đọc' }).click();
  await page.getByLabel('Tên hoặc mã bạn đọc').fill('Thẻ Mẫu');
  await page.getByRole('button', { name: 'Lấy danh sách' }).click();
  await page.getByText('1 thẻ, 1 trang.').waitFor();
  const card = page.locator('section[aria-label="Trang 1"]');
  await card.getByText('Lê Thẻ Mẫu').waitFor();
  await card.getByText('Sinh viên · Có giá trị đến 31/08/2030').waitFor();
  await shot(page, 'in-nhan-the');
  assert.match(sql(`SELECT count(*) FROM platform.audit_log WHERE action = 'label.print' AND detail ->> 'kind' = 'cards'`), /[1-9]/);
  assert.doesNotMatch(sql(`SELECT string_agg(detail::text, ' ') FROM platform.audit_log WHERE action = 'label.print'`), /SV-NHAN1|Lê Thẻ/);

  // Nút "In nhãn" ở trang biểu ghi
  await page.goto(`http://${admin}:${adminPort}/bien-muc/${book}`);
  await page.getByRole('link', { name: /^In nhãn \(\d+\)$/ }).click();
  await page.waitForURL(/\/in-nhan\?ids=/);
  await page.getByText(/^\d+ nhãn, \d+ trang\.$/).waitFor();
  // Quá giới hạn không áp dụng ở đây; vai trò thiếu thì bị chuyển về trang chủ
  await page.close();
}
