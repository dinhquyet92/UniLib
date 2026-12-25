/** Sự kiện của module payment (docs/dac-ta/payment.md, mục 6). Không có tên người hay nội dung chuyển khoản. */
export interface PaymentEvents {
  /** subject: payments/<mã giao dịch>. `amount` là phần đã ghi vào sổ phí, `excess` là phần chuyển thừa; đồng, số nguyên. */
  'vn.edu.unilib.payment.received.v1': {
    personId: string;
    personCode: string | null;
    amount: number;
    excess: number;
    source: 'statement' | 'gateway';
  };
  /** subject: statements/<mã lần nhập>. Đếm trên các dòng mới của lần nhập đó. */
  'vn.edu.unilib.payment.reconciled.v1': { lines: number; posted: number; pending: number; amount: number };
}
