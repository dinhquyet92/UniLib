// Nộp và duyệt luận văn (docs/13): kiểu dữ liệu, lời thường cho trạng thái, và cách gọi API từ trình duyệt.
import { area, type Lang, locale } from '../i18n';
import { luanVan } from '../i18n/areas/luan-van';

export type SubmissionState =
  | 'draft' | 'submitted' | 'advisor_review' | 'unit_review' | 'library_review' | 'changes_requested' | 'approved' | 'published' | 'rejected';

/** Lời thường cho trạng thái, theo ngôn ngữ giao diện. */
export const stateLabel = (state: SubmissionState, lang: Lang): string => area(lang, luanVan).states[state];
export const TONES: Partial<Record<SubmissionState, string>> = { published: 'good', approved: 'good', changes_requested: 'shelf', rejected: 'shelf' };

export interface SubmissionMetadata {
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: 'vi' | 'en';
  readonly year: number | null;
  readonly abstract: { readonly vi: string | null; readonly en: string | null };
  readonly keywords: readonly string[];
  readonly orgUnit: string | null;
  readonly program: string | null;
}
export interface Upload {
  readonly id: string;
  readonly objectId: string;
  readonly isNew: boolean;
  readonly label: string;
  readonly fileName: string;
  readonly size: number;
  readonly partSize: number;
  readonly received: number;
  readonly state: 'receiving' | 'queued' | 'scanning' | 'storing' | 'done' | 'rejected' | 'infected' | 'failed' | 'cancelled';
  readonly problem: string | null;
  readonly cancellable: boolean;
}
export interface SubmissionRestriction {
  readonly id: string;
  readonly kind: 'fulltext' | 'hidden';
  readonly state: 'proposed' | 'confirmed' | 'active' | 'declined' | 'cancelled' | 'lifted';
  readonly basis: string | null;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  readonly note: string | null;
}
/** Bộ đếm thời gian công khai toàn văn (docs/dac-ta/phap-ly-vn.md mục 3.6). */
export interface PeriodView {
  readonly status: 'not_counted' | 'counting' | 'met' | 'not_applicable';
  readonly reason: 'met' | 'counting' | 'degree' | 'before_rule' | 'missing_notice' | 'not_published' | 'restricted' | 'guest_blocked' | 'waiting';
  readonly openedAt: string | null;
  readonly dueAt: string | null;
  readonly daysLeft: number | null;
  readonly metAt: string | null;
}
export interface SubmissionView {
  readonly id: string;
  readonly version: number;
  readonly state: SubmissionState;
  readonly viewer: 'submitter' | 'advisor';
  readonly target: { readonly label: string };
  readonly metadata: SubmissionMetadata;
  readonly submitter: { readonly name: string; readonly code: string | null };
  readonly advisor: { readonly name: string; readonly email: string | null } | null;
  readonly submittedAt: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string;
  readonly handle: string | null;
  readonly instanceId: string;
  readonly files: { readonly objectId: string; readonly label: string; readonly versions: { readonly version: number; readonly pages: number | null; readonly size: number; readonly hasText: boolean | null; readonly createdAt: string }[] }[];
  readonly uploads: Upload[];
  readonly events: { readonly at: string; readonly by: string; readonly from: SubmissionState; readonly to: SubmissionState; readonly note: string | null }[];
  readonly restriction: SubmissionRestriction | null;
  /** null khi trường chưa bật tính năng, hoặc với giảng viên hướng dẫn. */
  readonly period: PeriodView | null;
  /** Khoa phải duyệt, chốt lúc nộp. */
  readonly unit: { readonly code: string; readonly name: string } | null;
  /** Khoa chọn được khi soạn; null khi loại này không qua khoa. */
  readonly units: { readonly code: string; readonly name: string }[] | null;
  readonly can: {
    readonly edit: boolean; readonly submit: boolean; readonly advise: boolean;
    readonly proposeRestriction: boolean; readonly cancelRestriction: boolean; readonly confirmRestriction: boolean;
  };
  readonly limits: { readonly maxBytes: number; readonly partBytes: number };
}
export interface SubmissionSummary {
  readonly id: string;
  readonly title: string;
  readonly state: SubmissionState;
  readonly target: string;
  readonly submitter: string;
  readonly updatedAt: string;
}

export interface Problem {
  readonly status: number;
  readonly code?: string;
  readonly message?: string;
  readonly fields?: Record<string, string>;
  readonly [key: string]: unknown;
}
export type Sent<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly problem: Problem };

/** Gọi API qua cầu nối của cổng. Không bao giờ ném: mất mạng cũng thành một lời báo. */
export async function send<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: object): Promise<Sent<T>> {
  try {
    const response = await fetch(`/api/luan-van${path ? `/${path}` : ''}`, {
      method,
      headers: { 'x-unilib': '1', ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data: data as T } : { ok: false, problem: { ...data, status: response.status } };
  } catch {
    return { ok: false, problem: { status: 0 } };
  }
}

export function explain({ status, message, fields }: Problem, lang: Lang): string {
  const t = area(lang, luanVan);
  if (status === 0) return t.offline;
  if (status === 401) return t.sessionOver;
  if (status === 404) return t.gone;
  if (fields) return t.badFields;
  return status < 500 && message ? message : t.serverError;
}

export const when = (iso: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
export const sizeOf = (bytes: number, lang: Lang) => bytes < 100_000
  ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : `${(bytes / 1024 / 1024).toLocaleString(locale(lang), { maximumFractionDigits: 1 })} MB`;

/** Xem nhanh trước khi gửi, để không mất công tải một tệp chắc chắn bị từ chối. Máy chủ vẫn kiểm lại. */
export async function checkFile(file: File, maxBytes: number, lang: Lang): Promise<string | null> {
  const t = area(lang, luanVan);
  if (file.size === 0) return t.emptyFile;
  if (file.size > maxBytes) return t.tooBig(maxBytes / 1024 / 1024);
  const head = await file.slice(0, 5).text().catch(() => null);
  if (head === null) return t.unreadable;
  return head === '%PDF-' ? null : t.notPdf;
}

const WAITS = [1_000, 2_000, 4_000, 8_000, 15_000];

/** Gửi tệp từng phần, tiếp từ phần máy chủ đã nhận; đứt mạng thì tự gửi lại phần dở. */
export async function transfer(upload: Upload, file: File, onProgress: (bytes: number) => void): Promise<{ upload: Upload } | { problem: Problem }> {
  const parts = Math.ceil(upload.size / upload.partSize);
  let now = upload;
  let failures = 0;
  while (now.state === 'receiving') {
    const n = now.received + 1;
    const from = now.received * upload.partSize;
    onProgress(from);
    const sent = n > parts
      ? await send<Upload>('POST', `uploads/${upload.id}/finish`)
      : await sendPart(`uploads/${upload.id}/parts/${n}`, file.slice(from, from + upload.partSize), (bytes) => onProgress(from + bytes));
    if (sent.ok) {
      now = sent.data;
      failures = 0;
      continue;
    }
    const wait = WAITS[failures++];
    if (wait === undefined || (sent.problem.status !== 0 && sent.problem.status < 500 && sent.problem.code !== 'order')) return { problem: sent.problem };
    if (sent.problem.code === 'order') now = { ...now, received: sent.problem.received as number };
    else await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return { upload: now };
}

/** XMLHttpRequest vì fetch không báo được tiến độ gửi. */
function sendPart(path: string, part: Blob, onProgress: (bytes: number) => void): Promise<Sent<Upload>> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `/api/luan-van/${path}`);
    request.setRequestHeader('x-unilib', '1');
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.timeout = 280_000;
    request.upload.onprogress = ({ loaded }) => onProgress(Math.min(loaded, part.size));
    request.onloadend = () => {
      let data = {};
      try { data = JSON.parse(request.responseText); } catch { /* đứt mạng: không có trả lời */ }
      resolve(request.status >= 200 && request.status < 300 ? { ok: true, data: data as Upload } : { ok: false, problem: { ...data, status: request.status } });
    };
    request.send(part);
  });
}
