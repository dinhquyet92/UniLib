import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Thư mục XSD đã đưa vào kho (không tải mạng khi chạy). Phần lớn là bản tự viết: xem ghi chú đầu từng tệp. */
export const XSD = (name: string) => fileURLToPath(new URL(`./xsd/${name}`, import.meta.url));

/**
 * Kiểm một chuỗi XML với lược đồ bằng xmllint. Thiếu xmllint thì HỎNG rõ ràng, không bỏ qua
 * (docs/dac-ta/repo-chuan.md, mục 8). Trả danh sách lỗi; rỗng là hợp lệ.
 */
export function xmllint(text: string, schema = 'validar.xsd'): string[] {
  const run = spawnSync('xmllint', ['--noout', '--nonet', '--schema', XSD(schema), '-'], { input: text, encoding: 'utf8' });
  if (run.error) throw new Error(`Cần cài xmllint (libxml2-utils) để chạy bài thử XSD: ${run.error.message}`);
  const lines = `${run.stderr}${run.stdout}`.split('\n').filter((line) => line.trim() !== '' && !/ validates$/.test(line));
  return run.status === 0 ? [] : lines;
}
