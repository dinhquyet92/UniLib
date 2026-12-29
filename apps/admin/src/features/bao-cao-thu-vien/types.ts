/** Báo cáo theo thông tư (docs/dac-ta/phap-ly-vn.md, mục 3.7). */
import type { Tone } from '@unilib/ui';

export const ROLE = 'compliance_reporter';
export const BRIDGE = 'bao-cao-thu-vien';
export const PATH = '/bao-cao-thu-vien';

export type Status = 'met' | 'short' | 'unverified' | 'no_data' | 'not_applicable';
export interface Standard {
  readonly id: string;
  readonly indicator: string;
  readonly document: string;
  readonly clause: string;
  readonly threshold: number;
  readonly appliesFrom: string;
  readonly confirmedAt: string | null;
  readonly confirmedBy: string | null;
  readonly version: number;
}
export interface Indicator {
  readonly key: string;
  readonly label: string;
  readonly status: Status;
  readonly provisional: 'met' | 'short' | null;
  readonly value: number | null;
  readonly valueUnit: string;
  readonly required: number | null;
  readonly standard: Omit<Standard, 'confirmedBy' | 'indicator'> | null;
  readonly thresholdUnit: string;
  readonly detail: string;
  readonly source: string;
  readonly notes: readonly string[];
}
export interface AnnualRow {
  readonly section: string;
  readonly label: string;
  readonly value: number | null;
  readonly hidden: boolean;
  readonly unit: string;
  readonly source: string;
}
export interface Report {
  readonly year: number;
  readonly until: string;
  readonly takenOn: string;
  readonly indicators: readonly Indicator[];
  readonly annual: readonly AnnualRow[];
}
export interface Closed {
  readonly id: string;
  readonly year: number;
  readonly revision: number;
  readonly sha256: string;
  readonly reason: string | null;
  readonly closedBy: string;
  readonly closedAt: string;
}
export const NUMBERS = {
  seats: 'Chỗ ngồi', readingArea: 'Diện tích phòng đọc (m²)', closedArea: 'Diện tích kho đóng (m²)', openArea: 'Diện tích kho mở (m²)',
  closedCopies: 'Số bản ở kho đóng', staff: 'Người làm thư viện', budget: 'Kinh phí hoạt động (đồng)',
} as const;
export type Facility = Readonly<Record<keyof typeof NUMBERS, number | null>> & {
  readonly libraryId: string; readonly code: string; readonly name: string; readonly copies: number; readonly version: number;
};
export interface Collection { readonly id: string; readonly code: string; readonly name: string; readonly internal: boolean }
export interface Impact {
  readonly takenOn: string;
  readonly sources: readonly { readonly key: string; readonly label: string; readonly purpose: string; readonly basis: string; readonly keep: string }[];
  readonly recipients: readonly { readonly kind: string; readonly name: string; readonly host: string | null; readonly data: string; readonly active: boolean }[];
  readonly subjects: number;
  readonly thresholds: readonly { readonly label: string; readonly count: number; readonly reached: boolean }[];
  readonly notes: readonly string[];
}

export const STATUS: Record<Status, { readonly text: string; readonly tone: Tone }> = {
  met: { text: 'Đạt', tone: 'ok' }, short: { text: 'Chưa đạt', tone: 'bad' }, unverified: { text: 'Chưa kết luận', tone: 'warn' },
  no_data: { text: 'Chưa có số liệu', tone: 'neutral' }, not_applicable: { text: 'Chưa có ngưỡng áp dụng', tone: 'neutral' },
};
const FORMAT = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
export const number = (n: number) => FORMAT.format(n);
/** yyyy-mm-dd hay thời điểm ISO ra ngày Việt Nam. */
export const day = (iso: string) => new Intl.DateTimeFormat('vi', { dateStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
export const shown = (row: AnnualRow) => (row.hidden ? 'Dưới 5 người, không hiện' : row.value === null ? 'Chưa có số liệu' : `${number(row.value)} ${row.unit}`);

export const thisYear = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric' }).format(new Date()));
/** Năm trên địa chỉ; sai hay thiếu thì năm nay. */
export function yearOf(raw: unknown): number {
  const year = Number(raw);
  return typeof raw === 'string' && Number.isInteger(year) && year >= 2000 && year <= thisYear() ? year : thisYear();
}
export const isId = (raw: unknown): raw is string => typeof raw === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw);
