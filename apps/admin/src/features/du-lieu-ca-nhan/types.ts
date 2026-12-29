/** Yêu cầu dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.1, 3.3, 4). Không có nội dung ghi chú hay lịch sử đọc của bạn đọc. */
export const ROLE = 'privacy_officer';

export interface Row {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly receivedAt: string;
  readonly ackDueAt: string;
  readonly dueAt: string;
  readonly extendedUntil: string | null;
  readonly closedAt: string | null;
  readonly assigneeId: string | null;
  readonly version: number;
  readonly personCode: string | null;
  readonly personName: string;
  readonly overdue: boolean;
  readonly ackOverdue: boolean;
}

export interface Detail {
  readonly request: {
    readonly id: string;
    readonly personId: string;
    readonly kind: string;
    readonly state: string;
    readonly detail: string | null;
    readonly receivedAt: string;
    readonly ackDueAt: string;
    readonly dueAt: string;
    readonly extendedUntil: string | null;
    readonly respondedAt: string | null;
    readonly closedAt: string | null;
    readonly outcome: string | null;
    readonly version: number;
    readonly assigneeId: string | null;
    readonly eraseRequestedBy: string | null;
    readonly eraseApprovedBy: string | null;
    readonly eraseSummary: Record<string, { deleted?: number; anonymised?: number; kept?: number }> | null;
  };
  readonly person: { readonly code: string | null; readonly name: string; readonly email: string | null; readonly status: string } | undefined;
  readonly events: { readonly at: string; readonly event: string; readonly detail: unknown; readonly actorName: string | null }[];
  readonly holds: { readonly source: string; readonly code: string; readonly message: { readonly vi: string; readonly en: string } }[];
  readonly canErase: boolean;
}

export const KIND: Record<string, string> = {
  access: 'Xem', rectify: 'Sửa', erase: 'Xoá', restrict: 'Hạn chế', object: 'Phản đối', export: 'Xuất', withdraw: 'Rút đồng ý',
};
/** Loại thủ thư ghi giúp tại quầy. */
export const COUNTER_KINDS = ['rectify', 'erase', 'restrict', 'object'] as const;

export const STATE: Record<string, string> = {
  received: 'Đã nhận', responded: 'Đã phản hồi', processing: 'Đang xử lý', done: 'Hoàn tất', partial: 'Hoàn tất một phần', refused: 'Từ chối', cancelled: 'Đã huỷ',
};
export const PERSON_STATUS: Record<string, string> = {
  active: 'đang học hoặc làm việc', departed: 'đã rời trường', erased: 'đã xoá dữ liệu', suspended: 'đang bị tạm khoá',
};
export const EVENT: Record<string, string> = {
  received: 'Đã nhận yêu cầu', assigned: 'Có người nhận việc', responded: 'Đã phản hồi người gửi', extended: 'Gia hạn',
  processing: 'Đang xử lý', done: 'Hoàn tất', partial: 'Hoàn tất một phần', refused: 'Từ chối', cancelled: 'Người gửi huỷ',
};

export type Tab = 'dang-xu-ly' | 'qua-han' | 'da-dong';
export const TAB_LABEL: Record<Tab, string> = { 'dang-xu-ly': 'Đang xử lý', 'qua-han': 'Quá hạn', 'da-dong': 'Đã đóng' };
export const TAB_EMPTY: Record<Tab, string> = {
  'dang-xu-ly': 'Không có yêu cầu đang chờ',
  'qua-han': 'Không có yêu cầu nào quá hạn',
  'da-dong': 'Chưa có yêu cầu nào đã đóng',
};

const DAY = 86_400_000;
export type Due = { readonly text: string; readonly tone: 'ok' | 'warn' | 'bad' | 'neutral' };

/** Hạn đang áp dụng: hạn gia hạn nếu có. Chữ luôn kèm ngày, không chỉ màu. */
export function dueOf(row: { closedAt: string | null; overdue?: boolean; dueAt: string; extendedUntil: string | null }, now = Date.now()): Due {
  if (row.closedAt) return { text: 'Đã đóng', tone: 'neutral' };
  const at = new Date(row.extendedUntil ?? row.dueAt).getTime();
  const late = row.overdue ?? at < now;
  if (late) return { text: 'Quá hạn', tone: 'bad' };
  return at - now <= 2 * DAY ? { text: 'Sắp đến hạn', tone: 'warn' } : { text: 'Còn hạn', tone: 'ok' };
}

export const dmy = (iso: string) =>
  new Intl.DateTimeFormat('vi', { dateStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
