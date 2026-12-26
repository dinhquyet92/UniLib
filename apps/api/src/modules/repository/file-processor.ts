import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

/** Lỗi của chính tệp, do bộ xử lý báo. Mã khớp với apps/file-processor/processor.py. */
export type ProcessProblem = 'password' | 'broken' | 'too_large' | 'still_active' | 'ocr_failed' | 'too_complex';

export interface Output {
  /** Tệp tạm trên máy worker; gọi dispose() khi xong. */
  readonly path: string;
  readonly size: number;
  readonly sha256: Buffer;
  readonly pages: number;
  /** Chữ từng trang, đã chuẩn hoá NFC và gộp khoảng trắng. Phần tử thứ n là trang n + 1. */
  readonly text: readonly string[];
}
export interface Cleaned extends Output {
  /** Số chỗ đã gỡ theo loại: javascript, attachments, actions, forms, media. */
  readonly removed: Readonly<Record<string, number>>;
  /** Các trang (từ 1) ít chữ mà có ảnh: cần OCR. */
  readonly needOcr: readonly number[];
}
export interface Recognised extends Output {
  readonly tried: number;
  readonly recognised: number;
  /** Số trang cần OCR nhưng vượt trần số trang. */
  readonly skipped: number;
  readonly engine: string;
}
export interface Picture extends Output {
  readonly mediaType: 'image/png' | 'image/webp';
}
/** Một trang đã dựng: ảnh WebP rộng 1240 px (xem docs/dac-ta/bao-ve-noi-dung.md, mục 4.3). */
export interface RenderedPage {
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly image: Buffer;
}
/** Mục lục của tài liệu; chỉ gồm mục có trang xác định. */
export interface OutlineItem {
  readonly title: string;
  readonly page: number;
  readonly children: readonly OutlineItem[];
}
export interface Rendered {
  readonly pages: readonly RenderedPage[];
  readonly outline: readonly OutlineItem[];
}
export type Result<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly problem: ProcessProblem };

export interface FileProcessor {
  clean(content: AsyncIterable<Buffer>, size: number, signal: AbortSignal): Promise<Result<Cleaned>>;
  /** Vẽ lại ảnh nhận diện thành PNG hoặc WebP, cỡ theo loại. */
  image(kind: string, content: Buffer, signal: AbortSignal): Promise<Result<Picture>>;
  /** Nhận tệp đã làm sạch. */
  ocr(cleaned: Output, signal: AbortSignal): Promise<Result<Recognised>>;
  /** Nhận bản đọc đã làm sạch; dựng từng trang thành ảnh WebP và đọc mục lục. */
  render(content: AsyncIterable<Buffer>, size: number, signal: AbortSignal): Promise<Result<Rendered>>;
  dispose(output: Output): Promise<void>;
}

/** Bộ xử lý không chạy được (thiếu ảnh, máy chủ container hỏng...): việc được thử lại sau. */
export class ProcessorError extends Error {}

export interface SandboxSettings {
  readonly image: string;
  readonly runtime: string;
  readonly ociRuntime: string | null;
  readonly cpus: number;
  readonly ocrMaxPages: number;
  readonly ocrMinutes: number;
  /** Trần số trang dựng cho một tài liệu. Mặc định 2000. */
  readonly renderMaxPages?: number;
}

const CLEAN_MINUTES = 10;
const IMAGE_MINUTES = 2;
const RENDER_MINUTES = 60;
const RENDER_PAGE_SECONDS = 60;
const RENDER_MAX_PAGES = 2000;
const MB = 1024 * 1024;
/** Báo cáo gồm cả chữ của mọi trang: 2.000 trang × 20.000 ký tự là trần trên. */
const MAX_REPORT = 160 * MB;

/**
 * Chạy apps/file-processor trong một container dùng một lần cho mỗi bước, theo docs/05 mục 5.4:
 * không mạng, không root, không quyền đặc biệt, hệ tệp chỉ đọc trừ /tmp trong RAM, có trần CPU,
 * RAM, số tiến trình và thời gian. Tệp vào qua stdin, kết quả ra stdout, không chia sẻ thư mục nào.
 */
export class SandboxProcessor implements FileProcessor {
  constructor(private readonly settings: SandboxSettings) {}

  async clean(content: AsyncIterable<Buffer>, size: number, signal: AbortSignal): Promise<Result<Cleaned>> {
    const result = await this.run('clean', [], content, size, CLEAN_MINUTES, signal);
    if (!result.ok) return result;
    const { report, output } = result;
    return { ok: true, ...output, removed: (report.removed ?? {}) as Record<string, number>, needOcr: (report.needOcr ?? []) as number[] };
  }

  async image(kind: string, content: Buffer, signal: AbortSignal): Promise<Result<Picture>> {
    const result = await this.run('image', ['--kind', kind], Readable.from([content]), content.length, IMAGE_MINUTES, signal);
    if (!result.ok) return result;
    return { ok: true, ...result.output, mediaType: result.report.mediaType as Picture['mediaType'] };
  }

  async ocr(cleaned: Output, signal: AbortSignal): Promise<Result<Recognised>> {
    const { cpus, ocrMaxPages, ocrMinutes } = this.settings;
    const args = ['--jobs', String(cpus), '--max-pages', String(ocrMaxPages)];
    const result = await this.run('ocr', args, createReadStream(cleaned.path), cleaned.size, ocrMinutes, signal);
    if (!result.ok) return result;
    const { report, output } = result;
    return {
      ok: true, ...output, tried: Number(report.tried), recognised: Number(report.recognised),
      skipped: Number(report.skipped), engine: String(report.engine),
    };
  }

  async render(content: AsyncIterable<Buffer>, size: number, signal: AbortSignal): Promise<Result<Rendered>> {
    const maxPages = this.settings.renderMaxPages ?? RENDER_MAX_PAGES;
    const result = await this.run('render', ['--max-pages', String(maxPages), '--render-timeout', String(RENDER_PAGE_SECONDS)], content, size, RENDER_MINUTES, signal);
    if (!result.ok) return result;
    const { report, output } = result;
    try {
      const listed = report.pages as { page: number; width: number; height: number; bytes: number }[];
      const outline = report.outline as OutlineItem[];
      const all = await readFile(output.path);
      let at = 0;
      const pages = listed.map(({ page, width, height, bytes }, index) => {
        if (page !== index + 1 || !(width > 0 && height > 0 && bytes > 0) || at + bytes > all.length) {
          throw new ProcessorError('Báo cáo dựng trang không đúng dạng');
        }
        const image = all.subarray(at, at + bytes);
        at += bytes;
        return { page, width, height, image };
      });
      if (at !== all.length || !Array.isArray(outline)) throw new ProcessorError('Báo cáo dựng trang không đúng dạng');
      return { ok: true, pages, outline };
    } finally {
      await this.dispose(output);
    }
  }

  async dispose(output: Output): Promise<void> {
    await rm(join(output.path, '..'), { recursive: true, force: true });
  }

  private async run(
    mode: 'clean' | 'ocr' | 'image' | 'render', extra: string[], content: AsyncIterable<Buffer>, size: number, minutes: number, signal: AbortSignal,
  ): Promise<{ ok: true; report: Record<string, unknown>; output: Output } | { ok: false; problem: ProcessProblem }> {
    signal.throwIfAborted();
    const { image, runtime, ociRuntime, cpus } = this.settings;
    const name = `unilib-xu-ly-${randomUUID()}`;
    // /tmp nằm trong RAM và tính vào trần bộ nhớ của container: đủ chỗ cho tệp vào, tệp ra và ảnh trang.
    const scratch = Math.ceil((size * 4) / MB) + 512 + (mode === 'render' ? 1024 : 0);
    const memory = scratch + (mode === 'ocr' ? 1536 + 512 * cpus : mode === 'render' ? 1536 : 1024);
    const child = spawn(runtime, [
      'run', '--rm', '-i', '--name', name, '--pull', 'never',
      '--network', 'none', '--read-only', '--tmpfs', `/tmp:rw,nosuid,nodev,noexec,size=${scratch}m,mode=1777`,
      '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--pids-limit', '256', '--memory', `${memory}m`, '--memory-swap', `${memory}m`, '--cpus', String(cpus),
      '--ulimit', 'nofile=1024:1024', '--log-driver', 'none',
      ...(ociRuntime ? ['--runtime', ociRuntime] : []),
      image, mode, '--max-bytes', String(size + MB), ...extra,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    const directory = await mkdtemp(join(tmpdir(), 'unilib-xu-ly-'));
    const path = join(directory, 'ra.pdf');
    let timedOut = false;
    const stop = () => {
      // Giết lệnh docker chưa dừng được container; phải bảo máy chủ container giết theo tên.
      spawn(runtime, ['kill', name], { stdio: 'ignore' }).on('error', () => {});
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => ((timedOut = true), stop()), minutes * 60_000);
    signal.addEventListener('abort', stop);

    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-8_000)));
    const closed = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve(code));
    });
    closed.catch(() => {});
    child.stdin.on('error', () => {}); // container dừng sớm; kết luận ở 'close'

    // stdout: một dòng JSON rồi tới byte PDF.
    const hash = createHash('sha256');
    const file = createWriteStream(path);
    const header: Buffer[] = [];
    let headerSize = 0;
    let report: Record<string, unknown> | null = null;
    let written = 0;
    let broken: Error | null = null;
    const reading = (async () => {
      for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
        let rest = chunk;
        if (!report) {
          const end = chunk.indexOf(0x0a);
          if (end < 0) {
            header.push(chunk);
            headerSize += chunk.length;
            if (headerSize > MAX_REPORT) throw new Error('báo cáo của bộ xử lý quá dài');
            continue;
          }
          header.push(chunk.subarray(0, end));
          report = JSON.parse(Buffer.concat(header).toString('utf8')) as Record<string, unknown>;
          rest = chunk.subarray(end + 1);
        }
        if (rest.length === 0) continue;
        written += rest.length;
        if (written > Number(report.pdfBytes ?? 0)) throw new Error('bộ xử lý trả thừa dữ liệu');
        hash.update(rest);
        if (!file.write(rest)) await new Promise<void>((resolve) => file.once('drain', () => resolve()));
      }
    })().catch((error: Error) => {
      broken = error;
      stop();
    });

    try {
      for await (const chunk of content) {
        if (child.stdin.destroyed || child.exitCode !== null) break;
        if (!child.stdin.write(chunk)) await new Promise<void>((resolve) => {
          const done = () => (child.stdin.off('drain', done), child.stdin.off('close', done), resolve());
          child.stdin.on('drain', done).on('close', done);
        });
      }
      child.stdin.end();
      let code: number | null;
      try {
        code = await closed;
      } catch (error) {
        throw new ProcessorError(`Không chạy được ${runtime}: ${(error as Error).message}`);
      }
      await reading;
      await new Promise<void>((resolve, reject) => file.end((error?: Error | null) => (error ? reject(error) : resolve())));
      signal.throwIfAborted();
      // Hết giờ hay vượt trần bộ nhớ (137) là do tệp quá nặng, làm lại cũng vậy.
      if (timedOut || code === 137) {
        await rm(directory, { recursive: true, force: true });
        return { ok: false, problem: mode === 'ocr' ? 'ocr_failed' : 'too_complex' };
      }
      if (broken) throw new ProcessorError(`Kết quả của bộ xử lý không đọc được: ${(broken as Error).message}`);
      if (code !== 0 || !report) {
        throw new ProcessorError(`Bộ xử lý tệp dừng với mã ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
      }
      const answer = report as Record<string, unknown>;
      if (answer.ok !== true) {
        await rm(directory, { recursive: true, force: true });
        return { ok: false, problem: String(answer.problem) as ProcessProblem };
      }
      if (written !== Number(answer.pdfBytes)) throw new ProcessorError('Bộ xử lý trả thiếu dữ liệu');
      if (mode === 'render') {
        const pages = answer.pages;
        if (!Array.isArray(pages) || pages.length === 0) throw new ProcessorError('Báo cáo dựng trang không đúng dạng');
        return { ok: true, report: answer, output: { path, size: written, sha256: hash.digest(), pages: pages.length, text: [] } };
      }
      const text = answer.text as string[];
      if (!Array.isArray(text) || text.length !== Number(answer.pages) || !text.every((page) => typeof page === 'string')) {
        throw new ProcessorError('Báo cáo của bộ xử lý không đúng dạng');
      }
      return { ok: true, report: answer, output: { path, size: written, sha256: hash.digest(), pages: Number(answer.pages), text } };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (child.exitCode === null) stop();
    }
  }
}
