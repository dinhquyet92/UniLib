// Chép phần PDF.js mà trình duyệt tải lúc chạy vào public/, để cổng tự phục vụ, không dùng CDN.
// Thư mục mang số phiên bản nên trình duyệt được giữ bản đã tải vô thời hạn.
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const root = fileURLToPath(new URL('../public/pdfjs', import.meta.url));
const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
const to = join(root, version);
if (!existsSync(join(to, 'LICENSE'))) {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(from, 'legacy/build/pdf.worker.min.mjs'), join(to, 'pdf.worker.min.mjs'));
  cpSync(join(from, 'legacy/web/images'), join(to, 'images'), { recursive: true });
  for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(join(from, name), join(to, name), { recursive: true });
  cpSync(join(from, 'LICENSE'), join(to, 'LICENSE')); // chép sau cùng: có tệp này là đã chép đủ
}
