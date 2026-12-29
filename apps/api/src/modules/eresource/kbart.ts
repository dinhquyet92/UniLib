/**
 * Đọc tệp KBART dạng TSV (docs/dac-ta/ill-nhan-authority.md, mục 3.4.4). Hàm thuần, không chạm CSDL.
 * Các cột lấy từ hiểu biết chung về KBART (chuẩn RP-9-2026 chưa đọc tài liệu). Lỗi một dòng chỉ bỏ dòng đó.
 */
import { gunzipSync } from 'node:zlib';

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const MAX_ERRORS = 200;

export class KbartError extends Error {}
const fail = (message: string): never => {
  throw new KbartError(message);
};

export interface Title {
  readonly rowKey: string;
  readonly publicationTitle: string;
  readonly printId: string | null;
  readonly onlineId: string | null;
  readonly titleUrl: string;
  readonly coverageFrom: string | null;
  readonly coverageTo: string | null;
  readonly embargo: string | null;
  readonly depth: string | null;
  readonly extra: Record<string, string>;
}
export interface LineError { readonly line: number; readonly message: string }
export interface Parsed {
  readonly titles: readonly Title[];
  /** Tối đa MAX_ERRORS dòng đầu. */
  readonly errors: readonly LineError[];
  readonly bad: number;
}

/** Tệp có thể gửi nén gzip (trình duyệt nén trước, để tệp 20 MB lọt giới hạn thân yêu cầu 10 MB); luôn chặn ở MAX_BYTES sau khi giải nén. */
export function readBytes(file: Buffer): string {
  const raw = file.length > 2 && file[0] === 0x1f && file[1] === 0x8b ? inflate(file) : file;
  if (raw.length > MAX_BYTES) fail('Tệp lớn quá 20 MB');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/^\uFEFF/, '');
  } catch {
    return fail('Tệp phải mã hoá UTF-8');
  }
}
function inflate(file: Buffer): Buffer {
  try {
    return gunzipSync(file, { maxOutputLength: MAX_BYTES + 1 });
  } catch (error) {
    return fail((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'Tệp lớn quá 20 MB' : 'Tệp nén bị hỏng');
  }
}

const COLUMNS = {
  publication_title: 'publicationTitle', print_identifier: 'printId', online_identifier: 'onlineId',
  date_first_issue_online: 'coverageFrom', date_last_issue_online: 'coverageTo', title_url: 'titleUrl',
  title_id: 'titleId', coverage_depth: 'depth', embargo_info: 'embargo',
} as const;
const LIMIT = { publicationTitle: 1000, printId: 50, onlineId: 50, coverageFrom: 100, coverageTo: 100, embargo: 100, depth: 100, titleId: 250, titleUrl: 2000 } as const;
const LABEL = { publicationTitle: 'publication_title', printId: 'print_identifier', onlineId: 'online_identifier', coverageFrom: 'date_first_issue_online', coverageTo: 'date_last_issue_online', embargo: 'embargo_info', depth: 'coverage_depth', titleId: 'title_id', titleUrl: 'title_url' } as const;
const HEADER = /^[A-Za-z0-9_.-]{1,60}$/;
const CONTROL = /[\p{Cc}\p{Cf}]/u;

/** http(s) hợp lệ, không có user:pass@. Trả về dạng chuẩn hoá hoặc null. */
export function httpUrl(value: string): string | null {
  if (!value || value.length > LIMIT.titleUrl || /[\s\\]/.test(value) || !/^https?:\/\/[^/?#@\\]+/i.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

export function parseKbart(content: string): Parsed {
  const lines = content.split(/\r\n|\n|\r/);
  while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop();
  if (!lines.length) fail('Tệp trống');
  const header = lines[0]!.split('\t').map((name) => name.trim());
  if (header.some((name) => !HEADER.test(name))) fail('Dòng đầu có tên cột không hợp lệ');
  if (new Set(header).size !== header.length) fail('Dòng đầu có tên cột lặp');
  for (const need of ['publication_title', 'title_url']) if (!header.includes(need)) fail(`Thiếu cột ${need} ở dòng đầu`);
  if (lines.length - 1 > MAX_ROWS) fail('Tệp quá 200.000 dòng');

  const titles: Title[] = [];
  const errors: LineError[] = [];
  const keys = new Set<string>();
  let bad = 0;
  const reject = (line: number, message: string) => {
    bad++;
    if (errors.length < MAX_ERRORS) errors.push({ line, message });
  };

  for (let i = 1; i < lines.length; i++) {
    const text = lines[i]!;
    const line = i + 1;
    if (text.trim() === '') continue;
    const cells = text.split('\t');
    if (cells.length > header.length) { reject(line, 'Nhiều cột hơn dòng đầu'); continue; }
    const field: Record<string, string> = {};
    const extra: Record<string, string> = {};
    let problem = '';
    header.forEach((name, index) => {
      const value = (cells[index] ?? '').trim();
      if (CONTROL.test(value)) problem ||= `Cột ${name} có ký tự điều khiển`;
      const known = COLUMNS[name as keyof typeof COLUMNS];
      if (known) field[known] = value;
      else if (value) extra[name] = value.length > 1000 ? value.slice(0, 1000) : value;
    });
    if (!problem) {
      for (const key of Object.keys(LIMIT) as (keyof typeof LIMIT)[]) {
        if ((field[key] ?? '').length > LIMIT[key]) { problem = `Cột ${LABEL[key]} dài quá ${LIMIT[key]} ký tự`; break; }
      }
    }
    if (!problem && !field.publicationTitle) problem = 'Thiếu publication_title';
    const titleUrl = problem ? null : httpUrl(field.titleUrl ?? '');
    if (!problem && !titleUrl) problem = field.titleUrl ? 'title_url không phải địa chỉ http(s) hợp lệ' : 'Thiếu title_url';
    if (problem) { reject(line, problem); continue; }

    const id = field.titleId || '';
    let rowKey = id ? id : `dong-${line}`;
    if (keys.has(rowKey)) rowKey = `${rowKey}#${line}`; // KBART cho phép một title_id nhiều dòng (mỗi giai đoạn một dòng)
    keys.add(rowKey);
    titles.push({
      rowKey: rowKey.slice(0, 300), publicationTitle: field.publicationTitle!, printId: field.printId || null, onlineId: field.onlineId || null,
      titleUrl: titleUrl!, coverageFrom: field.coverageFrom || null, coverageTo: field.coverageTo || null,
      embargo: field.embargo || null, depth: field.depth || null, extra: id && !('title_id' in extra) ? { ...extra, title_id: id } : extra,
    });
  }
  return { titles, errors, bad };
}
