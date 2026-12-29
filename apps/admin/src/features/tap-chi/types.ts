export const SERIALS_CLERK = 'serials_clerk';

export type IssueStatus = 'expected' | 'arrived' | 'late' | 'claimed' | 'missing' | 'unavailable' | 'bound';

/** Trạng thái viết bằng chữ, không chỉ bằng màu. */
export const STATUS_NAMES: Record<IssueStatus, string> = {
  expected: 'Chờ nhận', late: 'Chậm', claimed: 'Đã đòi', arrived: 'Đã nhận', missing: 'Thiếu', unavailable: 'Không phát hành', bound: 'Đã đóng tập',
};
export const STATUS_TONES: Record<IssueStatus, 'neutral' | 'ok' | 'warn' | 'bad'> = {
  expected: 'neutral', late: 'bad', claimed: 'warn', arrived: 'ok', missing: 'bad', unavailable: 'neutral', bound: 'ok',
};

export const SUBSCRIPTION_STATUS: Record<string, string> = { active: 'Đang hoạt động', paused: 'Tạm dừng', cancelled: 'Đã huỷ', expired: 'Hết hạn' };
export const MEDIUM: Record<string, string> = { print: 'In', electronic: 'Điện tử', both: 'In và điện tử' };
export const LOAN_TYPES: Record<string, string> = { reference: 'Đọc tại chỗ', standard: 'Mượn thường', short: 'Mượn ngắn hạn' };
export const MISSING_REASONS: Record<string, string> = { never_received: 'Không nhận được', sold_out: 'Nhà cung cấp hết hàng', damaged: 'Hỏng', lost: 'Mất' };
export const FREQ_UNITS: Record<string, string> = { day: 'Ngày', week: 'Tuần', month: 'Tháng', quarter: 'Quý', year: 'Năm' };
export const BINDING_STATUS: Record<string, string> = { collecting: 'Đang gom số', out: 'Đang ở nhà đóng', bound: 'Đã đóng xong' };

export interface Library { readonly id: string; readonly code: string; readonly name: Record<string, string> }
export interface VendorLite { readonly id: string; readonly code: string; readonly name: string }

export interface Subscription {
  readonly id: string;
  readonly instanceId: string;
  readonly vendorId: string | null;
  readonly libraryId: string;
  readonly medium: 'print' | 'electronic' | 'both';
  readonly status: 'active' | 'paused' | 'cancelled' | 'expired';
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly callNumber: string | null;
  readonly loanType: 'standard' | 'short' | 'reference';
  readonly loanAfterDays: number | null;
  readonly createItem: boolean;
  readonly barcodePrefix: string | null;
  readonly graceDays: number;
  readonly claimAfterDays: number;
  readonly maxClaims: number;
  readonly url: string | null;
  readonly price: number | null;
  readonly title: string;
  readonly issn: string | null;
  readonly vendorName: string | null;
}

export interface ListRow extends Subscription {
  readonly hasPattern: boolean;
  readonly nextLabel: string | null;
  readonly nextExpectedOn: string | null;
  readonly lateCount: number;
}

export interface Pattern {
  readonly freqUnit: 'day' | 'week' | 'month' | 'quarter' | 'year';
  readonly issuesPerUnit: number;
  readonly unitsPerIssue: number;
  readonly enum1Caption: string | null;
  readonly enum2Caption: string | null;
  readonly enum2PerEnum1: number | null;
  readonly chronCaption: string | null;
  readonly skipMonths: readonly number[];
  readonly firstExpected: string;
  readonly firstEnum1: number;
  readonly firstEnum2: number;
  readonly leadDays: number;
}

export interface Predicted { readonly seq: number; readonly label: string; readonly expectedOn: string }

export interface Issue {
  readonly id: string;
  readonly seq: number;
  readonly label: string;
  readonly kind: string;
  readonly expectedOn: string;
  readonly receivedOn: string | null;
  readonly status: IssueStatus;
  readonly missingReason: string | null;
  readonly barcode: string | null;
  readonly claimCount: number;
  readonly note: string | null;
  readonly daysLate: number;
  readonly suggestedBarcode: string | null;
}

export interface Binding {
  readonly id: string;
  readonly volumeLabel: string;
  readonly status: 'collecting' | 'out' | 'bound';
  readonly sentOn: string | null;
  readonly returnedOn: string | null;
  readonly cost: number | null;
  readonly issues: number;
}

export interface Detail {
  readonly enabled: boolean;
  readonly subscription: Subscription;
  readonly pattern: Pattern | null;
  readonly counts: Record<string, number>;
  readonly preview: readonly Predicted[];
}

export const libraryName = (libraries: readonly Library[], id: string) => libraries.find((l) => l.id === id)?.name.vi ?? '';

/** Ngày hôm nay theo giờ Việt Nam, yyyy-mm-dd. */
export const todayVn = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** dd/mm/yyyy từ yyyy-mm-dd. */
export const showDate = (value: string | null) => (value ? value.split('-').reverse().join('/') : '');
/** Khoá idempotency. getRandomValues chạy cả khi chạy thử qua http, randomUUID thì không. */
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Cơ sở mà người này được làm tạp chí: vai trò không gắn cơ sở là mọi cơ sở. */
export function reachable(roles: readonly { role: string; libraryId: string | null }[], libraries: readonly Library[]): Library[] {
  const grants = roles.filter(({ role }) => role === SERIALS_CLERK);
  return grants.some(({ libraryId }) => libraryId === null) ? [...libraries] : libraries.filter(({ id }) => grants.some(({ libraryId }) => libraryId === id));
}
