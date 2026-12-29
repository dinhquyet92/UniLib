/**
 * Hợp đồng cho mượn, trả, gia hạn dùng cho module khác (SIP2, chế độ mất mạng...). Đặc tả: docs/dac-ta/circulation-nang-cao.md.
 * Module dùng: `imports: [CirculationDeskModule]` (từ ../circulation/public.js) rồi tiêm `LoanPort`.
 */
import { HttpException } from '@nestjs/common';
import type { Principal } from '../../../auth/public.js';

/** Lý do từ chối, ổn định để giao diện và bên ngoài dựa vào (docs/14-muon-tra.md, mục 14.3). */
export type Refusal =
  | 'patron_inactive' | 'no_affiliation' | 'has_debt' | 'has_overdue' | 'limit_reached' | 'no_rule' | 'not_loanable'
  | 'already_on_loan' | 'held_for_other' | 'wrong_library' | 'unknown_barcode' | 'no_renewals_left' | 'overdue'
  | 'on_hold' | 'available' | 'already_borrowed' | 'already_held' | 'hold_limit' | 'no_copies' | 'over_balance'
  | 'receipt_used' | 'not_open' | 'not_blocked' | 'self_approval' | 'card_blocked';

/**
 * Ai đang thao tác. Người gọi phải đã xác thực chủ thể: `staff` là thủ thư đăng nhập (quyền theo vai trò quầy), `machine` là
 * trạm tự mượn, cầu nối SIP2... đã xác thực bằng token máy, chỉ cho mượn được sách của đúng cơ sở đặt máy.
 */
export type CirculationActor =
  | { readonly kind: 'staff'; readonly user: Principal }
  | { readonly kind: 'machine'; readonly clientId: string; readonly libraryId: string };

/** Bạn đọc theo mã nội bộ hoặc mã sinh viên/cán bộ (mã trên thẻ). */
export type PatronRef = { readonly id: string } | { readonly code: string };

export interface LoanTarget {
  readonly patron: PatronRef;
  readonly barcode: string;
}
/**
 * `key`: khoá idempotency do bên gọi tạo, 1 đến 128 ký tự, riêng cho từng thao tác. Gửi lại cùng khoá và cùng nội dung trong
 * 7 ngày thì nhận lại kết quả cũ, không làm lần hai. Cùng khoá mà khác nội dung: 409 `idempotency_mismatch`.
 * Lần bị từ chối không được nhớ: gửi lại thì xét lại từ đầu.
 */
export interface Keyed {
  readonly key: string;
}

export interface LoanCheck {
  readonly ok: boolean;
  readonly code: Refusal | null;
  readonly message: string | null;
  readonly dueAt: string | null;
}
export interface CheckoutResult {
  /** true: người này đang mượn cuốn này rồi, không tạo lượt mới. */
  readonly already: boolean;
  readonly loanId: string;
  readonly barcode: string;
  readonly title: string;
  readonly dueAt: string;
}
export interface CheckinResult {
  /** false: cuốn này không có ai mượn. */
  readonly returned: boolean;
  readonly barcode: string;
  readonly title: string;
  readonly daysLate: number;
  readonly fine: number;
  /** Khác null: để riêng cuốn này cho người đặt trước. */
  readonly hold: { readonly libraryId: string; readonly pickupUntil: string } | null;
  /** Có khi mượn liên cơ sở: để riêng cuốn này và gửi sang cơ sở đó. */
  readonly transferTo?: string;
}
export interface RenewResult {
  readonly loanId: string;
  readonly barcode: string;
  readonly title: string;
  readonly dueAt: string;
}

/**
 * Từ chối thì ném HttpException, đọc mã bằng `refusalOf`. Không kết quả nào chứa tên bạn đọc.
 * Gọi trong hay ngoài `Database.transaction()` đều được; gọi trong thì cùng thành hay cùng bại với bên gọi.
 */
export abstract class LoanPort {
  /** Chỉ kiểm tra, không ghi gì. */
  abstract check(target: LoanTarget, actor: CirculationActor): Promise<LoanCheck>;
  abstract checkout(input: LoanTarget & Keyed, actor: CirculationActor): Promise<CheckoutResult>;
  abstract checkin(input: { readonly barcode: string } & Keyed, actor: CirculationActor): Promise<CheckinResult>;
  /** Cuốn đang mượn phải đúng của bạn đọc đó. */
  abstract renew(input: LoanTarget & Keyed, actor: CirculationActor): Promise<RenewResult>;
}

export function refusalOf(error: unknown): Refusal | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  return typeof body === 'object' && 'code' in body ? (body.code as Refusal) : null;
}
