export const ACQUISITIONS = 'acquisitions';

export type Status = 'submitted' | 'approved' | 'rejected' | 'ordered' | 'received' | 'cancelled';
export const STATUS_NAMES: Record<Status, string> = {
  submitted: 'Chờ duyệt', approved: 'Chờ đặt', ordered: 'Đã đặt', received: 'Đã nhận', rejected: 'Từ chối', cancelled: 'Đã huỷ',
};

export interface Request {
  readonly id: string;
  readonly unitCode: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly isbn: string | null;
  readonly quantity: number;
  readonly received: number;
  readonly unitPrice: number;
  readonly requester: string | null;
  readonly reason: string | null;
  readonly status: Status;
  readonly note: string | null;
  readonly orderId: string | null;
  readonly instanceId: string | null;
}

export interface Overview {
  readonly enabled: boolean;
  readonly year: number;
  readonly units: readonly { readonly code: string; readonly name: string; readonly active: boolean }[];
  readonly spend: readonly { readonly unitCode: string; readonly budget: number | null; readonly committed: number; readonly spent: number }[];
  readonly requests: readonly Request[];
  readonly orders: readonly { readonly id: string; readonly vendor: string; readonly createdAt: string; readonly lines: number; readonly waiting: number }[];
  readonly suggestions: readonly { readonly query: string; readonly searches: number; readonly misses: number }[];
}

export const money = (value: number) => `${value.toLocaleString('vi')} đ`;
/** "1.200.000" hay "1200000" thành số; ô trống hay chữ thành NaN, API báo lỗi đúng ô. */
export const amount = (value: string) => (/^[\d.\s]+$/.test(value.trim()) ? Number(value.replace(/\D/g, '')) : Number.NaN);
