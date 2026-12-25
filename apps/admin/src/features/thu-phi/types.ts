export const CASHIER = 'cashier';

export interface Account {
  readonly bankBin: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountName: string;
  readonly prefix: string;
}
export interface Format {
  readonly ref: string;
  readonly date: string;
  readonly amount: string;
  readonly content: string;
}
export interface Settings {
  readonly account: Account | null;
  readonly format: Format;
}
export interface Line {
  readonly line: number;
  readonly bankRef: string;
  readonly occurredOn: string;
  readonly amount: number;
  readonly content: string;
  readonly result: 'posted' | 'pending' | 'already' | 'conflict';
  readonly reason: string | null;
  readonly patron: { readonly code: string | null; readonly name: string } | null;
  readonly posted: number;
  readonly excess: number;
}
export interface Imported {
  readonly dry: boolean;
  readonly lines: readonly Line[];
  readonly errors: readonly { readonly line: number; readonly message: string }[];
  readonly skipped: number;
}
export interface Transfer {
  readonly id: string;
  readonly bankRef: string;
  readonly amount: number;
  readonly posted: number | null;
  readonly content: string;
  readonly occurredOn: string;
  readonly status: 'pending' | 'posted' | 'ignored';
  readonly reason: string | null;
  readonly note: string | null;
  readonly excessNote: string | null;
  readonly code: string | null;
  readonly name: string | null;
}
export interface Transfers {
  readonly pending: readonly Transfer[];
  readonly excess: readonly Transfer[];
  readonly recent: readonly Transfer[];
}

export const REASONS: Record<string, string> = {
  no_reference: 'Nội dung không có mã nộp phí',
  ambiguous: 'Nội dung có mã của nhiều người',
  no_debt: 'Bạn đọc không còn nợ',
  over_balance: 'Số nợ vừa thay đổi, hãy ghi lại',
  receipt_used: 'Mã giao dịch này đã ghi trong sổ phí cho khoản khác',
};
export const vnd = (amount: number) => `${new Intl.NumberFormat('vi-VN').format(amount)} đ`;
export const day = (date: string) => date.split('-').reverse().join('/');
