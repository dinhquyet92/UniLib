import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PdfReport {
  readonly pages: number;
  /** false: bản quét chưa có lớp văn bản, trình đọc màn hình không đọc được. */
  readonly hasText: boolean;
}
export type Inspection = ({ readonly ok: true } & PdfReport) | { readonly ok: false; readonly problem: string };

const TIMEOUT_MS = 60_000;

/**
 * Mở thử PDF trong một tiến trình con bị tước quyền: chỉ đọc được thư viện PDF.js, không
 * ghi đĩa, không gọi chương trình khác, không thấy biến môi trường, có trần bộ nhớ và thời
 * gian. Vẫn còn mạng; bản dùng thật phải chạy trong container không mạng (docs/05 mục 5.4).
 */
export function inspectPdf(content: Buffer): Promise<Inspection> {
  const script = fileURLToPath(new URL('./pdf-inspector-child.mjs', import.meta.url));
  const library = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const child = spawn(
    process.execPath,
    ['--permission', `--allow-fs-read=${script}`, `--allow-fs-read=${library}/*`, '--max-old-space-size=512', script, library],
    { stdio: ['pipe', 'pipe', 'ignore'], env: {}, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' },
  );
  return new Promise((resolve, reject) => {
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.on('error', reject);
    child.stdin.on('error', () => {}); // tiến trình con chết sớm; kết luận ở 'close'
    child.on('close', () => {
      try {
        resolve(JSON.parse(output) as Inspection);
      } catch {
        resolve({ ok: false, problem: 'Tệp PDF hỏng hoặc quá phức tạp, không mở được' });
      }
    });
    child.stdin.end(content);
  });
}
