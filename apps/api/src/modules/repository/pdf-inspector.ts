import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PdfReport {
  readonly pages: number;
  /** false: bản quét chưa có lớp văn bản, trình đọc màn hình không đọc được. */
  readonly hasText: boolean;
  /** Mã JavaScript, tệp đính kèm, hành động tự chạy: phải gỡ trước khi phát. Rỗng là không có. */
  readonly active: readonly string[];
}
export type Inspection = ({ readonly ok: true } & PdfReport) | { readonly ok: false; readonly problem: string };

/** Chạy ở việc nền nên chờ được lâu; tệp vài nghìn trang cần hàng chục giây. */
const TIMEOUT_MS = 5 * 60_000;

/**
 * Mở thử PDF trong một tiến trình con bị tước quyền: chỉ đọc được thư viện PDF.js, không
 * ghi đĩa, không gọi chương trình khác, không thấy biến môi trường, có trần bộ nhớ và thời
 * gian. Vẫn còn mạng; phần nặng (làm sạch, OCR) chạy trong container không mạng (file-processor.ts).
 */
export async function inspectPdf(content: AsyncIterable<Buffer>, size: number, signal?: AbortSignal): Promise<Inspection> {
  signal?.throwIfAborted();
  const script = fileURLToPath(new URL('./pdf-inspector-child.mjs', import.meta.url));
  const library = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const child = spawn(
    process.execPath,
    ['--permission', `--allow-fs-read=${script}`, `--allow-fs-read=${library}/*`, '--max-old-space-size=512', script, library, String(size)],
    { stdio: ['pipe', 'pipe', 'ignore'], env: {}, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' },
  );
  const abort = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', abort);
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
  const closed = new Promise<NodeJS.Signals | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (_code, killed) => resolve(killed));
  });
  closed.catch(() => {}); // lỗi được báo ở await bên dưới, kể cả khi còn đang gửi
  child.stdin.on('error', () => {}); // tiến trình con chết sớm; kết luận ở 'close'
  try {
    for await (const chunk of content) {
      if (child.stdin.destroyed || child.exitCode !== null) break;
      if (!child.stdin.write(chunk)) await new Promise<void>((resolve) => {
        const done = () => (child.stdin.off('drain', done), child.stdin.off('close', done), resolve());
        child.stdin.on('drain', done).on('close', done);
      });
    }
    child.stdin.end();
    const killed = await closed;
    signal?.throwIfAborted();
    try {
      return JSON.parse(output) as Inspection;
    } catch {
      return {
        ok: false,
        problem: killed ? 'Tệp PDF quá phức tạp, kiểm mãi không xong. Hãy tách nhỏ hoặc xuất lại tệp' : 'Tệp PDF hỏng hoặc quá phức tạp, không mở được. Hãy xuất lại tệp',
      };
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    child.kill('SIGKILL'); // nguồn đứt giữa chừng thì không để lại tiến trình chờ mãi
  }
}
