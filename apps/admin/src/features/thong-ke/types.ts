export const ANALYST = 'analyst';
export const PERIODS = [3, 6, 12, 24, 36];

export interface Month {
  readonly month: string;
  readonly loans: number;
  readonly reads: number;
  readonly searches: number;
  readonly misses: number;
}
export interface Dashboard {
  readonly months: number;
  readonly totals: Omit<Month, 'month'> & { readonly copies: number; readonly turnover: number | null };
  readonly monthly: Month[];
  readonly byKind: { readonly kind: string; readonly copies: number; readonly loans: number; readonly turnover: number | null }[];
  /** null: từ 1 đến 4, không hiện. */
  readonly top: { readonly instanceId: string; readonly title: string; readonly loans: number | null; readonly reads: number | null }[];
  readonly unmet: { readonly query: string; readonly searches: number; readonly misses: number }[];
  readonly groups: { readonly group: string | null; readonly count: number | null }[];
  readonly usage: { readonly name: string; readonly count: number }[];
  readonly unused: {
    readonly months: number;
    readonly total: number;
    readonly items: { readonly instanceId: string; readonly title: string; readonly kind: string; readonly year: number | null; readonly copies: number }[];
  };
  readonly spend: {
    readonly year: number;
    readonly units: { readonly unitCode: string; readonly name: string; readonly budget: number | null; readonly committed: number; readonly spent: number }[];
  };
}

export interface Settings {
  readonly textbookPer1000: number;
  readonly requiredPer1000: number;
  readonly coveragePercent: number;
  readonly unusedMonths: number;
}
export interface Count {
  readonly listed: number;
  readonly available: number;
  readonly enough: number;
}
export interface Totals {
  readonly courses: number;
  readonly withList: number;
  readonly meeting: number;
  readonly listed: number;
  readonly available: number;
  readonly enough: number;
}
export interface Accreditation {
  readonly settings: Settings;
  readonly summary: Totals & {
    readonly students: number;
    readonly titles: number;
    readonly copies: number;
    readonly digitalTitles: number;
    readonly copiesPerStudent: number | null;
  };
  readonly units: (Totals & { readonly unit: string | null; readonly name: string })[];
  readonly courses: {
    readonly code: string;
    readonly title: string;
    readonly unit: string | null;
    readonly learners: number;
    readonly textbook: Count;
    readonly required: Count;
    readonly recommended: Count;
    readonly status: 'met' | 'short' | 'no_list';
  }[];
}
export type Maybe<T> = { readonly enabled: false } | ({ readonly enabled: true } & T);

export const number = new Intl.NumberFormat('vi-VN');
export const small = (n: number | null) => (n === null ? 'dưới 5' : number.format(n));
export const percent = (part: number, whole: number) => (whole ? `${Math.floor((part * 100) / whole)}%` : '—');
export const month = (value: string) => value.split('-').reverse().join('/');
