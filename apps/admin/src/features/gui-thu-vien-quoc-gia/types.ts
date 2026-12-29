/** Gói gửi Thư viện Quốc gia và nộp luận án (docs/dac-ta/phap-ly-vn.md, mục 3.8). */
import type { Tone } from '@unilib/ui';

export const PATH = '/gui-thu-vien-quoc-gia';
export interface Delivery {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly state: 'building' | 'ready' | 'sent' | 'confirmed' | 'failed';
  readonly error: string | null;
  readonly counts: { readonly included: number; readonly invalid: number; readonly excluded: number; readonly fulltext: number };
  readonly needsBuild: boolean;
  readonly fulltextDir: string | null;
  readonly packageSha256: string | null;
  readonly sentAt: string | null;
  readonly receiptNo: string | null;
  readonly confirmedOn: string | null;
  readonly createdAt: string;
  readonly version: number;
}
export interface Item {
  readonly id: string;
  readonly status: 'included' | 'invalid' | 'excluded';
  readonly problems: readonly string[];
  readonly basis: string | null;
  readonly title: string | null;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly kind: string;
  readonly canSendFulltext: boolean;
}
export interface DeliveryDetail { readonly delivery: Delivery; readonly items: readonly Item[]; readonly page: number; readonly pageSize: number; readonly total: number; readonly workerDirReady: boolean }
export type DepositState = 'not_submitted' | 'submitted' | 'not_applicable';
export interface Deposit {
  readonly instanceId: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly degree: 'bachelor' | 'master' | 'doctor' | null;
  readonly state: DepositState;
  readonly receiptNo: string | null;
  readonly submittedOn: string | null;
  readonly reason: string | null;
  readonly version: number;
}
export const KIND: Record<string, string> = {
  thesis: 'Khoá luận, luận văn, luận án', book: 'Sách', textbook: 'Giáo trình', article: 'Bài báo', journal: 'Tạp chí', dataset: 'Bộ dữ liệu',
  audio: 'Âm thanh', video: 'Video', map: 'Bản đồ', learning_object: 'Học liệu điện tử', learning_resource: 'Học liệu', other: 'Khác',
};
export const STATE: Record<Delivery['state'], { readonly text: string; readonly tone: Tone }> = {
  ready: { text: 'Chưa gửi', tone: 'neutral' }, building: { text: 'Đang chép toàn văn', tone: 'info' }, failed: { text: 'Chép toàn văn hỏng', tone: 'bad' },
  sent: { text: 'Đã gửi, chờ biên nhận', tone: 'warn' }, confirmed: { text: 'Đã có biên nhận', tone: 'ok' },
};
export const ITEM: Record<Item['status'], { readonly text: string; readonly tone: Tone }> = {
  included: { text: 'Trong gói', tone: 'ok' }, invalid: { text: 'Thiếu thông tin', tone: 'warn' }, excluded: { text: 'Không được gửi', tone: 'bad' },
};
export const PROBLEM: Record<string, string> = {
  missing_title: 'thiếu nhan đề', missing_year: 'thiếu năm', missing_author: 'thiếu tác giả', missing_language: 'thiếu ngôn ngữ',
  not_public: 'biểu ghi đang ẩn hoặc đã gỡ', in_review: 'bài nộp chưa duyệt xong', restricted: 'đề tài đang hoặc sắp bị hạn chế công bố', closed: 'có tệp đang đóng hoặc chưa đặt quyền đọc',
};
export const DEPOSIT: Record<DepositState, { readonly text: string; readonly tone: Tone }> = {
  not_submitted: { text: 'Chưa nộp', tone: 'warn' }, submitted: { text: 'Đã nộp', tone: 'ok' }, not_applicable: { text: 'Không áp dụng', tone: 'neutral' },
};
export const DEGREE = { bachelor: 'Đại học', master: 'Thạc sĩ', doctor: 'Tiến sĩ' } as const;
