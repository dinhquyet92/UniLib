// Chạy axe-core trong trang Playwright và so với danh sách lỗi nền (docs/dac-ta/van-hanh.md, mục 3).
// Tệp này không import axe-core (thư mục tests/ không resolve được): bên gọi đưa `axe.source` vào.

/** Mức WCAG đang giữ. */
export const MUC = ['wcag2a', 'wcag2aa', 'wcag21aa'];

/**
 * Rút selector của axe về phần nhận ra phần tử: bỏ tổ tiên, vị trí và mã sinh tự động.
 * Nhờ vậy đổi bố cục, thêm dòng vào bảng hay đổi dữ liệu thử không biến lỗi cũ thành lỗi mới.
 */
export function rutGon(target) {
  const full = target.flat().join(' ');
  // Khoảng trắng hay '>' nằm trong [...] hoặc "..." không phải chỗ ngắt tổ tiên.
  const last = full.match(/(?:\[[^\]]*\]|"[^"]*"|[^\s>+~\["]|\\.)+$/)?.[0] ?? full;
  return last
    .replace(/:nth-(?:child|of-type)\(\d+\)/g, '')
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '{id}')
    .replace(/#(?:\\:|_)[\w\\:«»-]+/g, '#{id}');
}

/** Quét trang đang mở, trả về mỗi phần tử vi phạm một dòng. */
export async function quet(page, axeSource, trang) {
  // Trình đọc ảnh trang: Playwright vẫn đếm lượt POST /v1/open tới cổng phát tệp là chưa xong dù ảnh đã tải hết (cookie thiết bị do chính lượt này đặt),
  // nên chờ yên lặng có hạn thay vì bắt buộc; bài thử gọi hàm này sau khi nội dung đã hiện.
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.evaluate(axeSource); // chạy qua giao thức gỡ lỗi nên CSP của trang không chặn
  const { violations, passes } = await page.evaluate(async (values) => {
    const result = await window.axe.run(document, { runOnly: { type: 'tag', values } });
    return { violations: result.violations, passes: result.passes.length };
  }, MUC);
  // Trang trắng hay trang lỗi thì gần như không có luật nào áp dụng: coi là chưa quét được.
  if (passes < 5) throw new Error(`Trợ năng: trang "${trang}" (${page.url()}) gần như trống, chỉ ${passes} luật áp dụng`);
  return violations.flatMap((violation) => violation.nodes.map((node) => ({
    trang,
    rule: violation.id,
    muc: violation.impact,
    phanTu: rutGon(node.target),
    target: node.target.flat().join(' '),
    html: node.html.slice(0, 200),
    goiY: (node.failureSummary ?? violation.help).replace(/\s+/g, ' ').slice(0, 300),
  })));
}

const khop = (nen, loi) => ['trang', 'rule', 'phanTu'].every((key) => nen[key] === '*' || nen[key] === loi[key]);

/** moi: lỗi không có trong danh sách nền; het: dòng nền không còn khớp lỗi nào. */
export function soSanh(timThay, danhSachNen) {
  return {
    moi: timThay.filter((loi) => !danhSachNen.some((nen) => khop(nen, loi))),
    het: danhSachNen.filter((nen) => !timThay.some((loi) => khop(nen, loi))),
  };
}
