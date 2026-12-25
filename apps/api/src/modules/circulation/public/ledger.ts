/**
 * Hợp đồng ghi vào sổ phí (đặc tả: docs/dac-ta/circulation-nang-cao.md). Module dùng: `imports: [CirculationDeskModule]`.
 * Cổng này không xét quyền: bên gọi phải tự kiểm chủ thể được phép ghi khoản thu.
 */
export interface LedgerPost {
  readonly personId: string;
  /** Hiện chỉ nhận khoản thu. Phạt và phí mất do mượn trả tự ghi, miễn giảm làm ở quầy. */
  readonly kind: 'payment';
  /** Đồng, số nguyên dương; sổ ghi thành số âm. */
  readonly amount: number;
  /**
   * Mã giao dịch bên tài chính, tối đa 64 ký tự, duy nhất trong trường, chung với số biên lai thu tại quầy. Nên có tiền tố
   * nguồn (ví dụ "bank:FT123") để không đụng số biên lai.
   */
  readonly externalRef: string;
}
export interface LedgerEntry {
  readonly id: string;
  readonly personId: string;
  readonly kind: 'payment';
  /** Số âm: làm giảm nợ. */
  readonly amount: number;
  readonly externalRef: string;
  readonly createdAt: string;
}
export interface Posted {
  readonly entry: LedgerEntry;
  /** true: `externalRef` này đã ghi từ trước, trả lại bút toán cũ. */
  readonly already: boolean;
  readonly balance: number;
}

export abstract class LedgerPort {
  /**
   * Từ chối (đọc mã bằng `refusalOf` ở ./loans.js): `over_balance` khi số tiền lớn hơn số nợ, `receipt_used` khi
   * `externalRef` đã dùng cho người khác hoặc số tiền khác. `createdBy`: mã người thu, bỏ trống nếu là máy.
   */
  abstract post(input: LedgerPost, createdBy?: string): Promise<Posted>;
}
