/**
 * Chỗ nối cổng thanh toán (docs/dac-ta/payment.md, mục 6). Hiện chỉ có VietQR: bạn đọc tự chuyển khoản, tiền về được biết
 * qua sao kê. Trường có cổng riêng thì cài `PaymentGateway` khác và để tuyến nhận báo tin của cổng gọi `PaymentIntake`.
 * Module dùng: `imports: [PaymentModule]`.
 */
export interface Receiver {
  /** Mã ngân hàng NAPAS, 6 chữ số. */
  readonly bankBin: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountName: string;
}
export interface PaymentRequest {
  readonly account: Receiver;
  /** Đồng, số nguyên dương. */
  readonly amount: number;
  /** Mã nộp phí của bạn đọc, phải đi theo khoản tiền để đối soát. */
  readonly reference: string;
}

export abstract class PaymentGateway {
  /** Chuỗi để dựng mã QR cho bạn đọc quét. */
  abstract qr(request: PaymentRequest): string;
}

export interface IncomingPayment {
  /** Mã giao dịch của ngân hàng hay cổng, duy nhất theo tài khoản nhận. */
  readonly bankRef: string;
  /** Đồng, số nguyên dương. */
  readonly amount: number;
  /** Nội dung chuyển khoản, nơi tìm mã nộp phí. */
  readonly content: string;
  /** yyyy-MM-dd. */
  readonly occurredOn: string;
}

export abstract class PaymentIntake {
  /**
   * Nhận tiền về từ cổng: chống trùng theo `bankRef`, khớp mã nộp phí, ghi sổ. Gọi lại cùng dữ liệu không ghi hai lần.
   * Bên gọi phải tự xác thực nguồn tin (chữ ký của cổng) trước khi gọi.
   */
  abstract receive(payments: readonly IncomingPayment[]): Promise<{ readonly posted: number; readonly pending: number }>;
}
