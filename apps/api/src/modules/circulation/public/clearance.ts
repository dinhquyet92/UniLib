/**
 * Hợp đồng "không nợ" (đặc tả: docs/dac-ta/circulation-nang-cao.md). Module dùng: `imports: [CirculationDeskModule]`.
 * Cổng này không xét quyền: bên gọi phải tự kiểm chủ thể được phép hỏi (ví dụ token máy `clearance:read`).
 */
export interface Clearance {
  readonly personCode: string;
  /** Không còn sách đang mượn và số dư bằng 0. */
  readonly clear: boolean;
  readonly openLoans: number;
  /** Đồng, số nguyên. */
  readonly balance: number;
  readonly checkedAt: string;
}

export abstract class ClearancePort {
  /** Theo mã sinh viên/cán bộ. null: trường này không có mã đó. Không bao giờ trả về tên sách hay lịch sử mượn. */
  abstract balance(personCode: string): Promise<Clearance | null>;
}
