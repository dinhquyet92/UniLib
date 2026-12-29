export const ACQUISITIONS = 'acquisitions';

export const VENDOR_KINDS = { publisher: 'Nhà xuất bản', agent: 'Đại lý', aggregator: 'Nhà tổng hợp dữ liệu', other: 'Khác' };
export const ORDER_FORMATS = { csv: 'CSV', pdf: 'PDF', edifact: 'EDIFACT' };
export const YEAR_STATUS = { planned: 'Chưa mở', open: 'Đang mở', closed: 'Đã đóng' };
export const FUND_STATUS = { active: 'Đang dùng', frozen: 'Tạm khoá', closed: 'Đã đóng' };
export const INVOICE_STATUS = { open: 'Chưa duyệt', approved: 'Đã duyệt', paid: 'Đã thanh toán', cancelled: 'Đã huỷ' };
export const INVOICE_TONE = { open: 'warn', approved: 'info', paid: 'ok', cancelled: 'neutral' } as const;
const SUBSCRIPTION_STATUS: Record<string, string> = { active: 'Đang đặt', paused: 'Tạm dừng', cancelled: 'Đã huỷ', expired: 'Hết hạn' };
export const subscriptionStatus = (status: string) => SUBSCRIPTION_STATUS[status] ?? status;

export type InvoiceStatus = keyof typeof INVOICE_STATUS;

export interface Vendor {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: keyof typeof VENDOR_KINDS;
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: string | null;
  readonly taxCode: string | null;
  readonly claimEmail: string | null;
  readonly orderFormat: keyof typeof ORDER_FORMATS;
  readonly active: boolean;
}
export interface Year {
  readonly year: number;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly status: keyof typeof YEAR_STATUS;
  readonly funds: number;
  readonly openInvoices: number;
}
export interface Fund {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly unitCode: string | null;
  readonly externalCode: string | null;
  readonly status: keyof typeof FUND_STATUS;
  readonly allocated: number;
  readonly committed: number;
  readonly expended: number;
}
export interface FundRequest {
  readonly id: string;
  readonly title: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly fundId: string | null;
  readonly fundCode: string | null;
  readonly fundYear: number | null;
}
export interface FundsView {
  readonly enabled: boolean;
  readonly year: number | null;
  readonly units: readonly { readonly code: string; readonly name: string; readonly active: boolean }[];
  readonly requests: readonly FundRequest[];
  readonly funds: readonly Fund[];
}
export interface InvoiceRow {
  readonly id: string;
  readonly invoiceNo: string;
  readonly invoiceDate: string;
  readonly fiscalYear: number;
  readonly total: number;
  readonly status: InvoiceStatus;
  readonly vendor: string;
}
export interface InvoiceLine {
  readonly requestId: string | null;
  readonly subscriptionId: string | null;
  readonly eresourceSubscriptionId: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly fundId: string;
  readonly fundCode: string;
}
export interface Invoice {
  readonly id: string;
  readonly mine: boolean;
  readonly vendorId: string;
  readonly vendor: string;
  readonly invoiceNo: string;
  readonly invoiceDate: string;
  readonly dueDate: string | null;
  readonly fiscalYear: number;
  readonly extraAmount: number;
  readonly total: number;
  readonly left: number;
  readonly status: InvoiceStatus;
  readonly createdBy: string;
  readonly approvedBy: string | null;
  readonly paidBy: string | null;
  readonly paidOn: string | null;
  readonly paymentRef: string | null;
}
export interface InvoiceView {
  readonly enabled: boolean;
  readonly invoice: Invoice;
  readonly lines: readonly InvoiceLine[];
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}
interface Source {
  readonly id: string;
  readonly title: string;
  readonly unitPrice: number;
}
export interface Sources {
  readonly requests: readonly (Source & { readonly fundId: string | null; readonly billable: number })[];
  readonly subscriptions: readonly Source[];
  readonly eresources: readonly Source[];
}
export interface Order {
  readonly id: string;
  /** Tên gõ tay lúc lập đơn. */
  readonly vendor: string;
  readonly vendorId: string | null;
  readonly vendorName: string | null;
  readonly createdAt: string;
  readonly exportedAt: string | null;
  readonly lines: number;
  readonly amount: number;
}

export const money = (value: number) => `${value.toLocaleString('vi')} đ`;
/** "1.200.000" hay "1200000" thành số; ô trống, chữ hay số lẻ thành NaN để API báo lỗi đúng ô. */
export const amount = (value: string) => {
  const text = value.replace(/\s/g, '');
  return /^(\d+|\d{1,3}(\.\d{3})+)$/.test(text) ? Number(text.replaceAll('.', '')) : Number.NaN;
};
/** yyyy-mm-dd thành ngày/tháng/năm. */
export const day = (value: string) => value.split('-').reverse().join('/');
export const moment = (iso: string) => new Date(iso).toLocaleDateString('vi', { timeZone: 'Asia/Ho_Chi_Minh' });

export interface FundNode extends Fund { readonly level: number; readonly leaf: boolean }
/** Xếp quỹ theo cây: cha rồi tới các con. */
export function tree(funds: readonly Fund[], parentId: string | null = null, level = 0): FundNode[] {
  return funds.filter((fund) => fund.parentId === parentId).flatMap((fund) => [
    { ...fund, level, leaf: !funds.some((other) => other.parentId === fund.id) }, ...tree(funds, fund.id, level + 1),
  ]);
}
export const left = ({ allocated, committed, expended }: Fund) => allocated - committed - expended;
/** Quỹ nhận khoản chi được: không có quỹ con, nó và mọi quỹ cha đang dùng. */
export function usable(funds: readonly Fund[]): Fund[] {
  const active = (fund: Fund | undefined): boolean => !!fund && fund.status === 'active' && (fund.parentId === null || active(funds.find(({ id }) => id === fund.parentId)));
  return tree(funds).filter((fund) => fund.leaf && active(fund));
}
