import { defineArea } from '../index';

/** Nộp phí bằng chuyển khoản (mã VietQR). */
export const thanhToan = defineArea(
  {
    title: 'Nộp phí bằng chuyển khoản',
    help: 'Quét mã bằng ứng dụng ngân hàng. Nếu tự nhập, hãy ghi đúng mã nộp phí vào nội dung chuyển khoản. Khoản nộp được ghi nhận sau khi thư viện đối soát sao kê, nên chưa trừ nợ ngay.',
    bank: 'Ngân hàng',
    number: 'Số tài khoản',
    holder: 'Chủ tài khoản',
    amount: 'Số tiền',
    content: 'Nội dung',
    qrLabel: 'Mã VietQR để nộp phí',
  },
  {
    title: 'Pay fees by bank transfer',
    help: 'Scan the code with your banking app. If you type the details yourself, put the exact payment reference in the transfer description. The payment is recorded after the library reconciles the bank statement, so your balance does not drop immediately.',
    bank: 'Bank',
    number: 'Account number',
    holder: 'Account holder',
    amount: 'Amount',
    content: 'Description',
    qrLabel: 'VietQR code for paying fees',
  },
);
