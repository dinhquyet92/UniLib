export const ACQUISITIONS = 'acquisitions';

export const KIND_NAMES: Record<string, string> = { book: 'Sách', journal: 'Tạp chí', database: 'Cơ sở dữ liệu', other: 'Khác' };
export const GROUP_NAMES: Record<string, string> = {
  undergraduate: 'Sinh viên đại học', postgraduate: 'Học viên sau đại học', lecturer: 'Giảng viên', staff: 'Cán bộ', alumni: 'Cựu sinh viên', guest: 'Khách',
};
export const REQUEST_NAMES: Record<string, string> = { submitted: 'chờ duyệt', approved: 'chờ đặt', ordered: 'đã đặt', received: 'đã nhận' };

export interface QueueRow {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly author: string | null;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly identifier: string | null;
  readonly url: string | null;
  readonly reason: string | null;
  readonly unitCode: string | null;
  readonly needCopies: boolean;
  readonly status: 'submitted' | 'reviewing';
  readonly createdAt: string;
  readonly person: string;
  readonly groups: readonly string[];
  readonly others: number;
  readonly requests: readonly { readonly id: string; readonly status: string; readonly unitCode: string; readonly quantity: number }[];
  readonly records: readonly { readonly id: string; readonly title: string; readonly visibility: string }[];
}

export interface Queue {
  readonly enabled: boolean;
  readonly rows: readonly QueueRow[];
  readonly units: readonly { readonly code: string; readonly name: string; readonly active: boolean }[];
}

/** "lecturer:CNTT" thành "Giảng viên, khoa CNTT". */
export function groupLabel(value: string, units: Queue['units']): string {
  const [kind, unit] = value.split(':');
  const name = GROUP_NAMES[kind!] ?? kind!;
  return unit ? `${name}, ${units.find(({ code }) => code === unit)?.name ?? unit}` : name;
}
