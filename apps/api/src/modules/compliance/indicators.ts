import { needed } from '../analytics/public/report-kit.js';
import type { Facility } from './facilities.js';
import type { Facts } from './facts.js';
import { DEFINITIONS, INDICATOR_KEYS, type IndicatorKey, type Standard } from './standards.js';

/** met, short: đã có số và ngưỡng đã được xác nhận. unverified: có số nhưng ngưỡng chưa ai đối chiếu văn bản gốc, nên chưa kết luận. */
export type Status = 'met' | 'short' | 'unverified' | 'no_data' | 'not_applicable';

export interface Indicator {
  readonly key: IndicatorKey;
  readonly label: string;
  readonly status: Status;
  /** Kết quả nếu ngưỡng đúng. null khi chưa có số liệu. */
  readonly provisional: 'met' | 'short' | null;
  /** Số đo được, làm tròn xuống hai chữ số. null: chưa có số liệu. */
  readonly value: number | null;
  readonly valueUnit: string;
  /** Số đo phải từ mức này trở lên. */
  readonly required: number | null;
  readonly standard: Omit<Standard, 'confirmedBy'> | null;
  readonly thresholdUnit: string;
  /** Con số cấu thành, để tính lại bằng tay được. */
  readonly detail: string;
  readonly source: string;
  readonly notes: readonly string[];
}

interface Measure {
  /** Chưa làm tròn: so với ngưỡng bằng số này, để 99,996% không thành 100%. */
  readonly raw: number | null;
  readonly unit: string;
  readonly required: number;
  readonly detail: string;
  readonly source: string;
  readonly notes: readonly string[];
}
const NUMBER = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
const show = (n: number) => NUMBER.format(n);
const floor2 = (n: number) => Math.floor(n * 100 + 1e-9) / 100;

/** Cộng một cột của mọi cơ sở. Còn cơ sở chưa nhập thì null: tổng thiếu không được đem so với ngưỡng. */
export function total(facilities: readonly Facility[], value: (f: Facility) => number | null): number | null {
  if (!facilities.length) return null;
  return facilities.reduce<number | null>((sum, f) => {
    const n = value(f);
    return sum === null || n === null ? null : sum + n;
  }, 0);
}

/** Định mức bản đang áp dụng, cho chỉ số tính theo định mức của chỉ số khác. */
interface Rates { readonly textbook: number; readonly reference: number }

const MEASURES: Record<IndicatorKey, (facts: Facts, threshold: number, rates: Rates) => Measure> = {
  textbook_copies: (facts, rate) => copies(facts, rate, ['textbook']),
  reference_copies: (facts, rate) => copies(facts, rate, ['required', 'recommended']),
  digitised,
  internal_digital: ({ internal }, percent) => ({
    raw: internal?.titles ? (internal.digital / internal.titles) * 100 : null, unit: '%', required: percent,
    detail: internal ? `${show(internal.digital)} trên ${show(internal.titles)} tài liệu có tệp đọc` : '',
    source: 'Biểu ghi trong bộ sưu tập đánh dấu nội sinh', notes: internal ? [] : ['Chưa đánh dấu bộ sưu tập nội sinh nào.'],
  }),
  seats: (facts, percent) => {
    const seats = total(facts.facilities, (f) => f.seats);
    return {
      raw: seats !== null && facts.learners !== null ? (seats / facts.learners) * 100 : null, unit: '% người học', required: percent,
      detail: facts.learners === null ? '' : `${seats === null ? 'Chưa đủ số chỗ' : `${show(seats)} chỗ`}, ${show(facts.learners)} người học`,
      source: 'Nhập tay theo cơ sở; người học lấy từ danh sách lớp', notes: [...missing(facts, (f) => f.seats), ...learnerNotes(facts)],
    };
  },
  seat_area: (facts, area) => {
    const [seats, reading] = [total(facts.facilities, (f) => f.seats), total(facts.facilities, (f) => f.readingArea)];
    return {
      raw: seats && reading !== null ? reading / seats : null, unit: 'm² mỗi chỗ', required: area,
      detail: seats && reading !== null ? `${show(reading)} m² cho ${show(seats)} chỗ` : '', source: 'Nhập tay theo cơ sở',
      notes: missing(facts, (f) => (f.seats === null ? null : f.readingArea)),
    };
  },
  reading_area: (facts, area) => {
    const reading = total(facts.facilities, (f) => f.readingArea);
    return { raw: reading, unit: 'm²', required: area, detail: '', source: 'Nhập tay theo cơ sở', notes: missing(facts, (f) => f.readingArea) };
  },
  closed_stack: (facts, rate) => stack(facts, rate, (f) => f.closedArea, (f) => f.closedCopies),
  open_stack: (facts, rate) => stack(facts, rate, (f) => f.openArea, (f) => (f.closedCopies === null ? null : Math.max(0, f.copies - f.closedCopies))),
  usage: (facts, rate) => {
    const uses = facts.online === null ? null : facts.loans + facts.online;
    return {
      raw: uses && facts.learners !== null ? uses / facts.learners : null, unit: 'lượt mỗi người học', required: rate,
      detail: `${show(facts.loans)} lượt mượn, ${facts.online === null ? 'chưa có số lượt đọc online' : `${show(facts.online)} lượt đọc, tải online`}`,
      source: 'Mượn trả và thống kê lượt dùng',
      notes: [
        'Chưa xác minh thế nào là lượt sử dụng "hợp lệ" (Phụ lục II của thông tư). Lượt của khách chưa đăng nhập cũng nằm trong số này.',
        ...(facts.downloadsSince === null || facts.downloadsSince > `${facts.year}-01-01` ? [`Lượt tải chỉ được đếm ${facts.downloadsSince ? `từ ${facts.downloadsSince}` : 'khi hệ thống bắt đầu gom'}, trước đó chỉ có lượt mở đọc.`] : []),
        ...(facts.until < `${facts.year}-12-31` ? [`Năm chưa hết, số tính tới ${facts.until}.`] : []),
        ...learnerNotes(facts),
      ],
    };
  },
};

const learnerNotes = ({ learners, learnersHidden }: Facts) =>
  learners !== null ? [] : [learnersHidden ? 'Trường có dưới 5 người học trong năm nên không hiện số.' : 'Chưa có danh sách lớp của năm này nên chưa biết số người học.'];
const missing = ({ facilities }: Facts, value: (f: Facility) => number | null) => {
  const without = facilities.filter((f) => value(f) === null);
  return !facilities.length ? ['Trường chưa khai cơ sở nào.'] : without.length ? [`Còn ${without.length} trên ${facilities.length} cơ sở chưa nhập số.`] : [];
};
const asOfNow = (facts: Facts) => (facts.until < facts.today ? [`Tính theo lớp và số bản ngày ${facts.today}, không phải cuối năm ${facts.year}.`] : []);

/** Các dòng học liệu xét được: học phần đã biết số người học. */
function titles({ courses }: Facts, rate: number, requirements: readonly string[]) {
  const all = courses.flatMap((course) => course.items.filter((i) => requirements.includes(i.requirement)).map((item) => ({ ...item, need: needed(rate, course.learners) })));
  return { known: all.flatMap(({ need, holdings }) => (need === null ? [] : [{ need, holdings }])), unknown: all.filter(({ need }) => need === null).length };
}
const unknownNote = (unknown: number) => (unknown ? [`Bỏ qua ${unknown} dòng của học phần chưa có số người học.`] : []);

function copies(facts: Facts, rate: number, requirements: readonly string[]): Measure {
  const { known, unknown } = titles(facts, rate, requirements);
  const enough = known.filter(({ need, holdings: h }) => h && (h.unlimited || h.copies + h.seats >= need)).length;
  return {
    raw: known.length ? (enough / known.length) * 100 : null, unit: '% tên đủ bản', required: 100,
    detail: known.length ? `${show(enough)} trên ${show(known.length)} tên theo học phần đủ bản` : '',
    source: 'Danh mục học liệu theo học phần; bản in cộng lượt đọc đồng thời', notes: [...unknownNote(unknown), ...asOfNow(facts)],
  };
}

/** Định mức bản lấy theo từng loại: giáo trình và tài liệu tham khảo có định mức khác nhau, nên cần cả hai ngưỡng kia. */
function digitised(facts: Facts, percent: number, rates: Rates): Measure {
  const groups = [titles(facts, rates.textbook, ['textbook']), titles(facts, rates.reference, ['required', 'recommended'])];
  const known = groups.flatMap((g) => g.known);
  const enough = known.filter(({ need, holdings: h }) => h && (h.unlimited || h.seats * 100 >= need * percent)).length;
  return {
    raw: known.length ? (enough / known.length) * 100 : null, unit: '% tên đủ bản số', required: 100,
    detail: known.length ? `${show(enough)} trên ${show(known.length)} tên có quyền đọc đồng thời từ ${show(percent)}% định mức bản` : '',
    source: 'Danh mục học liệu theo học phần; quyền đọc đồng thời của bản số',
    notes: ['Cách quy đổi tài liệu số ra bản là giả định, chờ pháp chế.', ...unknownNote(groups.reduce((n, g) => n + g.unknown, 0)), ...asOfNow(facts)],
  };
}

function stack(facts: Facts, rate: number, area: (f: Facility) => number | null, held: (f: Facility) => number | null): Measure {
  const [m2, n] = [total(facts.facilities, area), total(facts.facilities, held)];
  return {
    raw: m2 !== null && n ? m2 / (n / 1000) : null, unit: 'm² trên 1.000 bản', required: rate,
    detail: m2 !== null && n !== null ? `${show(m2)} m² cho ${show(n)} bản` : '',
    source: 'Diện tích và số bản kho đóng nhập tay; tổng số bản tự đếm',
    notes: [...missing(facts, (f) => (area(f) === null ? null : held(f))), ...(n === 0 ? ['Không có bản nào ở loại kho này.'] : []), ...asOfNow(facts)],
  };
}

export function evaluate(facts: Facts, standards: ReadonlyMap<IndicatorKey, Standard>): Indicator[] {
  const rates = {
    textbook: standards.get('textbook_copies')?.threshold ?? DEFINITIONS.textbook_copies.threshold,
    reference: standards.get('reference_copies')?.threshold ?? DEFINITIONS.reference_copies.threshold,
  };
  const confirmed = (key: IndicatorKey) => standards.get(key)?.confirmedAt != null;
  return INDICATOR_KEYS.map((key): Indicator => {
    const found = standards.get(key);
    const { label, unit: thresholdUnit, threshold } = DEFINITIONS[key];
    const measure = MEASURES[key](facts, found?.threshold ?? threshold, rates);
    // Tính theo định mức bản của hai chỉ số kia thì hai định mức đó cũng phải được xác nhận.
    const verified = confirmed(key) && (key !== 'digitised' || (confirmed('textbook_copies') && confirmed('reference_copies')));
    const { raw, required, unit: valueUnit, detail, source, notes } = measure;
    const provisional = raw === null ? null : raw >= required ? 'met' : 'short';
    const { confirmedBy: _, ...standard } = found ?? { confirmedBy: null };
    return {
      key, label, thresholdUnit, valueUnit, detail, source, notes,
      status: !found ? 'not_applicable' : provisional === null ? 'no_data' : !verified ? 'unverified' : provisional,
      provisional: found ? provisional : null,
      value: raw === null ? null : floor2(raw),
      required: found ? required : null,
      standard: found ? (standard as Omit<Standard, 'confirmedBy'>) : null,
    };
  });
}
