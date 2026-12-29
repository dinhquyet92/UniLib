import { isMonth, lastDay, MAX_MONTHS, type Month, monthCount } from '../months.js';
import { type Exception, exception } from './exceptions.js';

export const REPORTS = {
  ir: { id: 'IR', name: 'Item Report', about: 'Từng tài liệu' },
  tr: { id: 'TR', name: 'Title Report', about: 'Từng sách, tạp chí, luận văn' },
  pr: { id: 'PR', name: 'Platform Report', about: 'Cả kho, theo loại tài liệu' },
  dr: { id: 'DR', name: 'Database Report', about: 'Từng bộ sưu tập' },
} as const;
export type ReportKey = keyof typeof REPORTS;
export const isReport = (value: unknown): value is ReportKey => typeof value === 'string' && Object.hasOwn(REPORTS, value);

const ITEM_METRICS = ['Total_Item_Investigations', 'Total_Item_Requests', 'Unique_Item_Investigations', 'Unique_Item_Requests'] as const;
/** Chỉ dùng cho Data_Type là Book. Mỗi biểu ghi sách là một nhan đề nên bằng số Unique_Item. */
export const TITLE_METRICS = ['Unique_Title_Investigations', 'Unique_Title_Requests'] as const;
export type Metric = (typeof ITEM_METRICS)[number] | (typeof TITLE_METRICS)[number];
export const metricsOf = (report: ReportKey): readonly Metric[] => (report === 'ir' ? ITEM_METRICS : [...ITEM_METRICS, ...TITLE_METRICS]);

/** Loại tài liệu của UniLib theo tên Data_Type của COUNTER 5.1 (mục 3.3.2). */
export const DATA_TYPES: Readonly<Record<string, string>> = {
  thesis: 'Thesis_or_Dissertation', book: 'Book', textbook: 'Book', article: 'Article', journal: 'Journal', dataset: 'Dataset',
  audio: 'Sound', video: 'Audiovisual', map: 'Image', learning_object: 'Interactive_Resource', learning_resource: 'Interactive_Resource', other: 'Other',
};
/** Biểu ghi đã xoá: còn số nhưng không còn biết là loại gì. */
export const UNKNOWN_TYPE = 'Unspecified';
const KNOWN_TYPES = new Set([...Object.values(DATA_TYPES), UNKNOWN_TYPE]);

export interface ReportRequest {
  readonly from: Month;
  readonly to: Month;
  /** null: không lọc. */
  readonly metrics: readonly string[] | null;
  readonly dataTypes: readonly string[] | null;
  /** Lỗi bỏ qua được: báo cáo vẫn trả, kèm các dòng này. */
  readonly notes: readonly Exception[];
}

/** Tháng của yyyy-mm hoặc yyyy-mm-dd; ngày không có thật thì undefined. */
function monthOf(value: unknown): Month | undefined {
  if (typeof value !== 'string') return undefined;
  const month = value.slice(0, 7);
  if (!isMonth(month)) return undefined;
  return value === month || (/^\d{4}-\d\d-\d\d$/.test(value) && value.slice(8) >= '01' && value <= lastDay(month)) ? month : undefined;
}

/** Đọc tham số của một báo cáo. Trả về một Exception khi không làm được. `own`: tham số do nơi gọi tự xử lý. */
export function parseRequest(report: ReportKey, query: Record<string, unknown>, own: readonly string[]): ReportRequest | Exception {
  const [from, to] = [monthOf(query.begin_date), monthOf(query.end_date)];
  if (!from || !to) return exception(3020, 'begin_date and end_date are required, as yyyy-mm or yyyy-mm-dd');
  if (monthCount(from, to) < 1) return exception(3020, 'end_date is before begin_date');
  if (monthCount(from, to) > MAX_MONTHS) return exception(3020, `At most ${MAX_MONTHS} months per request`);

  const notes: Exception[] = [];
  const pick = (name: string, known: { has(value: string): boolean }): string[] | null => {
    const value = query[name];
    if (value === undefined || value === '') return null;
    const asked = [...new Set((typeof value === 'string' ? value : '').split('|'))];
    const good = asked.filter((one) => known.has(one));
    if (good.length < asked.length) notes.push(exception(3060, name));
    return good.length ? good : null; // giá trị lạ thì bỏ qua như Appendix D
  };
  const metrics = pick('metric_type', new Set<string>(metricsOf(report)));
  const dataTypes = pick('data_type', KNOWN_TYPES);
  const known = new Set(['begin_date', 'end_date', 'metric_type', 'data_type', ...own]);
  // Chỉ nhắc lại tên tham số trông bình thường, tối đa 10.
  const strange = Object.keys(query).filter((name) => !known.has(name));
  if (strange.length) notes.push(exception(3050, strange.filter((name) => /^\w{1,40}$/.test(name)).slice(0, 10).join('|') || undefined));
  return { from, to, metrics, dataTypes, notes };
}
