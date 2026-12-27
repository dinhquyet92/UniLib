// Chờ trình đọc hiện nội dung: chữ của PDF.js, hoặc ảnh trang với tài liệu được bảo vệ.
// Bản dựng trang do việc nền của worker làm; chưa xong thì trình đọc báo "đang chuẩn bị", bấm Thử lại.
const CONTENT = '.page[data-page-number] .textLayer span, .paged-page img';

export async function readerReady(page, { minutes = 3 } = {}) {
  for (let i = 0; i < minutes * 20; i++) {
    try {
      await page.locator(CONTENT).first().waitFor({ timeout: 3_000 });
      return;
    } catch {
      if (await page.getByRole('heading', { name: 'Tài liệu đang được chuẩn bị' }).count()) {
        await page.waitForTimeout(2_000);
        await page.getByRole('button', { name: 'Thử lại' }).click().catch(() => {});
      }
    }
  }
  throw new Error('Trình đọc không hiện nội dung');
}
