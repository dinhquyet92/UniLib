import { HttpException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { invalid } from '../catalog/public.js';

export type Raw = Readonly<Record<string, unknown>>;
export const ROLES = ['borrower', 'lender'] as const;
export const KINDS = ['loan', 'copy'] as const;
export const STATES = ['requested', 'approved', 'shipped', 'received', 'returned', 'cancelled'] as const;
export type Role = (typeof ROLES)[number];
export type Kind = (typeof KINDS)[number];
export type State = (typeof STATES)[number];

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEY = /^[\w-]{8,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FEE = 100_000_000;

const MESSAGES = {
  bad_transition: 'Yêu cầu đã đổi, hãy tải lại trang.',
  feature_off: 'Trường chưa bật tính năng Liên thư viện. Quản trị trường bật ở mục Tính năng.',
  key_reused: 'Khoá của yêu cầu này đã dùng cho một yêu cầu khác. Hãy tải lại trang.',
  open_limit: 'Bạn đã có 5 yêu cầu đang mở. Hãy huỷ bớt hoặc chờ thư viện xử lý xong.',
  wrong_library: 'Bạn không phụ trách liên thư viện ở cơ sở này.',
  partner_taken: 'Đã có đối tác tên này.',
  on_loan: 'Cuốn này đang được mượn.',
  held: 'Cuốn này đang giữ cho bạn đọc đặt trước.',
  in_transit: 'Cuốn này đang được chuyển giữa hai cơ sở.',
  lent_out: 'Cuốn này đã hứa hoặc đang cho một thư viện khác mượn.',
} as const;
export type Code = keyof typeof MESSAGES;
export const fail = (code: Code, status = 409) => new HttpException({ code, message: MESSAGES[code] }, status);
export const isCode = (value: unknown): value is Code => typeof value === 'string' && Object.hasOwn(MESSAGES, value);

export const ILL_LIBRARIAN = 'ill_librarian';
/** Cơ sở người này phụ trách; null: mọi cơ sở. */
export function librariesOf({ roles }: Principal): string[] | null {
  const mine = roles.filter(({ role }) => role === ILL_LIBRARIAN).map(({ libraryId }) => libraryId);
  return mine.includes(null) ? null : (mine as string[]);
}

/** Gom lỗi của mọi ô rồi báo một lần. */
export class Form {
  private readonly errors: Record<string, string> = {};
  constructor(private readonly body: Raw) {}

  wrong(field: string, message: string): null {
    this.errors[field] ??= message;
    return null;
  }
  text(field: string, max: number, required?: string): string | null {
    const raw = this.body[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') return this.wrong(field, 'Phải là chữ');
    const text = (raw ?? '').normalize('NFC').replaceAll('\r\n', '\n').trim();
    if (!text) return required ? this.wrong(field, required) : null;
    if (text.length > max || text.includes('\u0000')) return this.wrong(field, `Tối đa ${max.toLocaleString('vi')} ký tự`);
    return text;
  }
  one<T extends string>(field: string, options: readonly T[]): T {
    const found = options.find((option) => option === this.body[field]);
    if (!found) this.wrong(field, 'Hãy chọn một mục');
    return found ?? (options[0] as T);
  }
  id(field: string, required?: string): string | null {
    const raw = this.body[field];
    if (raw === undefined || raw === null || raw === '') return required ? this.wrong(field, required) : null;
    return typeof raw === 'string' && UUID.test(raw) ? raw.toLowerCase() : this.wrong(field, 'Mã không hợp lệ');
  }
  /** Ngày dạng 2027-01-31, từ hôm nay trở đi. */
  day(field: string): string | null {
    const raw = this.body[field];
    if (raw === undefined || raw === null || raw === '') return null;
    const real = typeof raw === 'string' && DAY.test(raw) && !Number.isNaN(Date.parse(raw)) && new Date(raw).toISOString().startsWith(raw);
    if (!real) return this.wrong(field, 'Ngày không hợp lệ');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    if (raw < today) return this.wrong(field, 'Ngày này đã qua');
    return raw < '2100' ? raw : this.wrong(field, 'Ngày không hợp lệ');
  }
  key(): string {
    const raw = this.body.requestKey;
    if (typeof raw === 'string' && KEY.test(raw)) return raw;
    this.wrong('requestKey', 'Thiếu khoá của yêu cầu');
    return '';
  }
  amount(field: string): number | null {
    const raw = this.body[field];
    if (raw === null) return null;
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= MAX_FEE ? raw : this.wrong(field, 'Hãy nhập số tiền từ 0 đến 100.000.000 đồng');
  }
  done(): void {
    if (Object.keys(this.errors).length > 0) throw invalid(this.errors);
  }
}

export interface Citation {
  readonly title: string; readonly author: string | null; readonly isbn: string | null; readonly issn: string | null;
  readonly citation: string | null; readonly pages: string | null; readonly note: string | null; readonly neededBy: string | null;
}
export const citationOf = (form: Form): Citation => ({
  title: form.text('title', 500, 'Hãy nhập nhan đề') ?? '',
  author: form.text('author', 300), isbn: form.text('isbn', 20), issn: form.text('issn', 20),
  citation: form.text('citation', 1000), pages: form.text('pages', 100), note: form.text('note', 1000), neededBy: form.day('neededBy'),
});
