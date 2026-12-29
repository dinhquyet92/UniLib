import type { Pattern } from './forecast.js';

/** Một số báo, vừa đủ để tính holdings. */
export interface HoldingIssue {
  readonly seq: number;
  readonly enum1: number;
  readonly enum2: number;
  readonly chronYear: number | null;
  readonly chronMonth: number | null;
  readonly label: string;
  readonly kind: string;
  readonly status: string;
}

type Captions = Pick<Pattern, 'enum1Caption' | 'enum2Caption' | 'freqUnit' | 'issuesPerUnit' | 'unitsPerIssue'>;

export interface Run {
  readonly from: HoldingIssue;
  readonly to: HoldingIssue;
  /** Dạng văn bản, ví dụ `v.12:no.1-6 (2026:01-06)`. */
  readonly text: string;
}

export interface Holdings {
  /** Cả phần tóm tắt, ví dụ `v.12:no.1-6 (2026:01-06); v.12:no.8 (2026:08)`. Rỗng khi chưa nhận số nào. */
  readonly summary: string;
  readonly runs: readonly { readonly text: string; readonly count: number }[];
  /** Nhãn các số thiếu nằm giữa các số đã nhận (ghi chú công khai). */
  readonly missing: readonly string[];
}

const RECEIVED = new Set(['arrived', 'bound']);
const pad = (month: number | null) => String(month ?? 0).padStart(2, '0');

function enumText(captions: Captions, a: HoldingIssue, b: HoldingIssue): string {
  const one = (x: HoldingIssue) => [captions.enum1Caption && `${captions.enum1Caption}${x.enum1}`, captions.enum2Caption && `${captions.enum2Caption}${x.enum2}`].filter(Boolean).join(':');
  if (a.enum1 !== b.enum1) return `${one(a)}-${one(b)}`;
  const head = captions.enum1Caption ? `${captions.enum1Caption}${a.enum1}` : '';
  if (!captions.enum2Caption) return head;
  const tail = a.enum2 === b.enum2 ? `${captions.enum2Caption}${a.enum2}` : `${captions.enum2Caption}${a.enum2}-${b.enum2}`;
  return head ? `${head}:${tail}` : tail;
}

function chronText(captions: Captions, a: HoldingIssue, b: HoldingIssue): string {
  if (a.chronYear === null || b.chronYear === null) return '';
  if (captions.freqUnit === 'year') return a.chronYear === b.chronYear ? String(a.chronYear) : `${a.chronYear}-${b.chronYear}`;
  const [m1, m2] = [pad(a.chronMonth), pad(b.chronMonth)];
  if (a.chronYear !== b.chronYear) return `${a.chronYear}:${m1}-${b.chronYear}:${m2}`;
  return m1 === m2 ? `${a.chronYear}:${m1}` : `${a.chronYear}:${m1}-${m2}`;
}

/**
 * Gom các số đã nhận (đã nhận hay đã đóng tập) thành khoảng liên tục theo thứ tự phát hành. Số chưa về, đang đòi hay thiếu
 * làm đứt khoảng; số không phát hành thì bỏ qua, không làm đứt. Chỉ tính số thường: phụ trương, số ghép, mục lục để thủ thư ghi tay.
 */
export function holdings(captions: Captions, issues: readonly HoldingIssue[]): Holdings {
  const ordered = issues.filter(({ kind, status }) => kind === 'regular' && status !== 'unavailable').toSorted((a, b) => a.seq - b.seq);
  const runs: { from: HoldingIssue; to: HoldingIssue; count: number }[] = [];
  let open: { from: HoldingIssue; to: HoldingIssue; count: number } | null = null;
  for (const issue of ordered) {
    if (RECEIVED.has(issue.status)) {
      if (open) {
        open.to = issue;
        open.count += 1;
      } else {
        open = { from: issue, to: issue, count: 1 };
        runs.push(open);
      }
    } else {
      open = null;
    }
  }
  const texts = runs.map(({ from, to, count }) => {
    const chron = chronText(captions, from, to);
    return { text: `${enumText(captions, from, to)}${chron ? ` (${chron})` : ''}`.trim(), count };
  });
  // Chỉ số thiếu nằm giữa hai khoảng đã nhận mới là "thiếu"; số chưa về ở cuối thì chưa tính.
  const lastReceived = runs.length ? runs[runs.length - 1]!.to.seq : -1;
  const firstReceived = runs.length ? runs[0]!.from.seq : Infinity;
  const missing = ordered.filter(({ status, seq }) => status === 'missing' && seq > firstReceived && seq < lastReceived).map(({ label }) => label);
  return { summary: texts.map(({ text }) => text).join('; '), runs: texts, missing };
}

export interface MarcField {
  readonly tag: '853' | '863';
  readonly indicators: string;
  readonly subfields: readonly (readonly [string, string])[];
  /** Dạng văn bản một dòng, ví dụ `863 00 $8 1.1 $a 12 $b 1-6 $i 2026 $j 01-06`. */
  readonly text: string;
}

/** Mã tần suất của 853 `$w`; chỉ những chu kỳ có mã rõ ràng, còn lại bỏ trống để thủ thư ghi tay (docs/dac-ta/serials-bo-sung.md mục 3.2). */
export function frequencyCode({ freqUnit, issuesPerUnit, unitsPerIssue }: Captions): string | null {
  if (issuesPerUnit === 1 && unitsPerIssue === 1) return { day: 'd', week: 'w', month: 'm', quarter: 'q', year: 'a' }[freqUnit];
  if (freqUnit === 'week' && issuesPerUnit === 1 && unitsPerIssue === 2) return 'e';
  if (freqUnit === 'month' && issuesPerUnit === 1 && unitsPerIssue === 2) return 'b';
  if (freqUnit === 'month' && issuesPerUnit === 2 && unitsPerIssue === 1) return 's';
  if (freqUnit === 'year' && issuesPerUnit === 2 && unitsPerIssue === 1) return 'f';
  return null;
}

const dollar = (subfields: readonly (readonly [string, string])[]) => subfields.map(([code, value]) => `$${code} ${value}`).join(' ');

/**
 * MARC Holdings ở mức 853 (một trường mô tả caption và chu kỳ) cộng một 863 cho mỗi khoảng liên tục. Không có 866 hay 867,
 * không nén hay mở rộng tự động: chỉ thị đều là 0. Số thiếu giữa khoảng ghi ở `$z` của 863 liền sau chỗ thiếu.
 */
export function marcHoldings(captions: Captions & { chronCaption: string | null }, issues: readonly HoldingIssue[]): MarcField[] {
  const head: [string, string][] = [['8', '1']];
  if (captions.enum1Caption) head.push(['a', captions.enum1Caption]);
  if (captions.enum2Caption) head.push(['b', captions.enum2Caption]);
  head.push(['i', '(year)']);
  if (captions.freqUnit !== 'year') head.push(['j', '(month)']);
  const code = frequencyCode(captions);
  if (code) head.push(['w', code]);
  else head.push(['z', 'Chu kỳ phát hành không theo mã tần suất chuẩn']);
  const fields: MarcField[] = [{ tag: '853', indicators: '00', subfields: head, text: `853 00 ${dollar(head)}` }];

  const ordered = issues.filter(({ kind, status }) => kind === 'regular' && status !== 'unavailable').toSorted((a, b) => a.seq - b.seq);
  const received = (issue: HoldingIssue) => RECEIVED.has(issue.status);
  let n = 0;
  let from: HoldingIssue | null = null;
  let to: HoldingIssue | null = null;
  const flush = (note: string | null = null) => {
    if (!from || !to) return;
    n += 1;
    const sub: [string, string][] = [['8', `1.${n}`]];
    if (captions.enum1Caption) sub.push(['a', from.enum1 === to.enum1 ? String(from.enum1) : `${from.enum1}-${to.enum1}`]);
    if (captions.enum2Caption) sub.push(['b', from.enum1 === to.enum1 && from.enum2 === to.enum2 ? String(from.enum2) : `${from.enum2}-${to.enum2}`]);
    if (from.chronYear !== null && to.chronYear !== null) {
      sub.push(['i', from.chronYear === to.chronYear ? String(from.chronYear) : `${from.chronYear}-${to.chronYear}`]);
      if (captions.freqUnit !== 'year') sub.push(['j', from.chronYear === to.chronYear && from.chronMonth === to.chronMonth ? pad(from.chronMonth) : `${pad(from.chronMonth)}-${pad(to.chronMonth)}`]);
    }
    if (note) sub.push(['z', note]);
    fields.push({ tag: '863', indicators: '00', subfields: sub, text: `863 00 ${dollar(sub)}` });
    from = null;
    to = null;
  };
  for (const issue of ordered) {
    if (received(issue)) {
      from ??= issue;
      to = issue;
    } else {
      flush();
    }
  }
  flush();
  // Số thiếu nằm giữa các khoảng đã nhận gom vào ghi chú công khai của khoảng cuối.
  const { missing } = holdings(captions, issues);
  if (missing.length && fields.length > 1) {
    const last = fields[fields.length - 1]!;
    const sub: [string, string][] = [...last.subfields.map(([code, value]): [string, string] => [code, value]), ['z', `Thiếu: ${missing.join(', ')}`]];
    fields[fields.length - 1] = { ...last, subfields: sub, text: `863 00 ${dollar(sub)}` };
  }
  return fields;
}
