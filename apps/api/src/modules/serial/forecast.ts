/** Chu kỳ phát hành của một đăng ký (bảng serial.pattern). Các hàm ở tệp này thuần, không đụng CSDL. */
export interface Pattern {
  readonly freqUnit: 'day' | 'week' | 'month' | 'quarter' | 'year';
  readonly issuesPerUnit: number;
  readonly unitsPerIssue: number;
  readonly enum1Caption: string | null;
  readonly enum2Caption: string | null;
  readonly enum2PerEnum1: number | null;
  readonly chronCaption: string | null;
  readonly skipMonths: readonly number[];
  /** Ngày dự kiến nhận số đầu tiên, dạng yyyy-mm-dd. */
  readonly firstExpected: string;
  readonly firstEnum1: number;
  readonly firstEnum2: number;
  /** Số ngày từ lúc phát hành đến lúc thư viện nhận được. */
  readonly leadDays: number;
}

/** Một số báo dự kiến. */
export interface Predicted {
  readonly seq: number;
  readonly enum1: number;
  readonly enum2: number;
  readonly chronYear: number;
  readonly chronMonth: number;
  readonly label: string;
  /** Ngày dự kiến nhận, yyyy-mm-dd. */
  readonly expectedOn: string;
}

/** Số đã có trước đó, đủ để tính số kế tiếp. */
export type Previous = Pick<Predicted, 'seq' | 'enum1' | 'enum2' | 'expectedOn'>;

const DAY = 86_400_000;
const MONTHS: Record<Pattern['freqUnit'], number> = { day: 0, week: 0, month: 1, quarter: 3, year: 12 };
const DAYS: Record<Pattern['freqUnit'], number> = { day: 1, week: 7, month: 365.25 / 12, quarter: 365.25 / 4, year: 365.25 };
/** Chặn vòng lặp khi toàn bộ tháng bị bỏ qua. */
const MAX_SKIPS = 400;

const parse = (value: string) => {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};
const format = (time: number) => new Date(time).toISOString().slice(0, 10);
const daysIn = (year: number, month0: number) => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

/** Cộng ngày vào chuỗi yyyy-mm-dd. */
export const addDays = (date: string, days: number) => format(parse(date) + days * DAY);

/** Cộng tháng, giữ nguyên "ngày neo" (31 tháng 1 cộng một tháng ra 28 hay 29 tháng 2, cộng tiếp ra lại 31 tháng 3). */
function addMonths(date: string, months: number, anchorDay: number): string {
  const d = new Date(parse(date));
  const index = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(index / 12);
  const month0 = index - year * 12;
  return format(Date.UTC(year, month0, Math.min(anchorDay, daysIn(year, month0))));
}

/** Khoảng cách giữa hai số liên tiếp: `units_per_issue / issues_per_unit` đơn vị. Bước nguyên theo tháng thì cộng tháng, còn lại cộng ngày. */
function advance(pattern: Pattern, date: string, anchorDay: number): string {
  const { freqUnit, issuesPerUnit, unitsPerIssue } = pattern;
  const months = (MONTHS[freqUnit] * unitsPerIssue) / issuesPerUnit;
  if (MONTHS[freqUnit] > 0 && Number.isInteger(months)) return addMonths(date, months, anchorDay);
  return addDays(date, Math.max(1, Math.round((DAYS[freqUnit] * unitsPerIssue) / issuesPerUnit)));
}

const monthOf = (date: string) => Number(date.slice(5, 7));

/** Nhãn hiển thị, ví dụ "v.12 no.3 (2026-03)". Chu kỳ theo năm thì chỉ ghi năm. */
export function labelOf(pattern: Pattern, enum1: number, enum2: number, year: number, month: number): string {
  const parts: string[] = [];
  if (pattern.enum1Caption) parts.push(`${pattern.enum1Caption}${enum1}`);
  if (pattern.enum2Caption) parts.push(`${pattern.enum2Caption}${enum2}`);
  const when = pattern.freqUnit === 'year' ? String(year) : `${year}-${String(month).padStart(2, '0')}`;
  parts.push(`(${pattern.chronCaption ? `${pattern.chronCaption} ` : ''}${when})`);
  return parts.join(' ');
}

/**
 * Số kế tiếp sau `previous` (null: số đầu tiên theo `first_expected`). Ngày phát hành là ngày nhận trừ `lead_days`;
 * tháng nằm trong `skip_months` thì không có số, bước tiếp theo. Hết `enum2_per_enum1` thì tăng enum1 và đưa enum2 về 1.
 */
export function nextIssue(pattern: Pattern, previous: Previous | null): Predicted {
  const first = addDays(pattern.firstExpected, -pattern.leadDays);
  const anchor = Number(first.slice(8, 10));
  let published = previous ? addDays(previous.expectedOn, -pattern.leadDays) : first;
  if (previous) published = advance(pattern, published, anchor);
  for (let skipped = 0; pattern.skipMonths.includes(monthOf(published)); skipped++) {
    if (skipped >= MAX_SKIPS) throw new RangeError('Mọi tháng đều bị bỏ qua');
    published = advance(pattern, published, anchor);
  }
  let enum1 = pattern.firstEnum1;
  let enum2 = pattern.firstEnum2;
  if (previous) {
    enum1 = previous.enum1;
    enum2 = previous.enum2 + 1;
    if (pattern.enum2PerEnum1 !== null && enum2 > pattern.enum2PerEnum1) {
      enum1 += 1;
      enum2 = 1;
    }
  }
  const chronYear = Number(published.slice(0, 4));
  const chronMonth = monthOf(published);
  return {
    seq: previous ? previous.seq + 1 : 1,
    enum1, enum2, chronYear, chronMonth,
    label: labelOf(pattern, enum1, enum2, chronYear, chronMonth),
    expectedOn: addDays(published, pattern.leadDays),
  };
}

/** Các số kế tiếp có ngày nhận không quá `until`, tối đa `limit` số. */
export function predictUntil(pattern: Pattern, previous: Previous | null, until: string, limit = 500): Predicted[] {
  const out: Predicted[] = [];
  let last = previous;
  while (out.length < limit) {
    const next = nextIssue(pattern, last);
    if (next.expectedOn > until) break;
    out.push(next);
    last = next;
  }
  return out;
}

/** Các số đầu tiên theo chu kỳ, để thủ thư xem thử khi sửa chu kỳ. */
export function preview(pattern: Pattern, count = 5): Predicted[] {
  const out: Predicted[] = [];
  while (out.length < count) out.push(nextIssue(pattern, out.at(-1) ?? null));
  return out;
}
