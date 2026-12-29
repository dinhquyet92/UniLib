/** GET /v1/analytics/usage (docs/dac-ta/bao-quan-thong-ke.md, mục 3.7). */
export interface Metrics<T = number> {
  readonly totalInvestigations: T;
  readonly uniqueInvestigations: T;
  readonly totalRequests: T;
  readonly uniqueRequests: T;
}
export type Group = 'month' | 'collection' | 'type';

export interface UsageReport {
  readonly from: string;
  readonly to: string;
  readonly group: Group;
  /** Ngày bắt đầu đếm; null: việc nền chưa chạy lần nào. */
  readonly since: string | null;
  readonly totals: Metrics;
  readonly robots: number;
  readonly dropped: number;
  /** null: ẩn vì nhóm nhỏ. */
  readonly rows: readonly (Metrics<number | null> & { readonly key: string | null; readonly label: string | null })[];
  /** null ở từng số: từ 1 đến 4. */
  readonly top: readonly (Metrics<number | null> & { readonly instanceId: string; readonly title: string | null })[];
}

export const GROUPS: readonly (readonly [string, Group, string])[] = [
  ['thang', 'month', 'Theo tháng'], ['bo-suu-tap', 'collection', 'Theo bộ sưu tập'], ['loai', 'type', 'Theo loại tài liệu'],
];
export const METRICS: readonly (readonly [keyof Metrics, string])[] = [
  ['totalRequests', 'Đọc, tải: tổng'], ['uniqueRequests', 'Đọc, tải: duy nhất'],
  ['totalInvestigations', 'Xem: tổng'], ['uniqueInvestigations', 'Xem: duy nhất'],
];

/** Tháng cách `month` (yyyy-mm) `back` tháng về trước. */
export const monthsBefore = (month: string, back: number): string => {
  const [year, at] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, at - 1 - back, 1)).toISOString().slice(0, 7);
};
export const thisMonth = (): string => new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()).slice(0, 7);
export const day = (iso: string): string => iso.split('-').reverse().join('/');
