/** Sự kiện của module circulation (docs/14-muon-tra.md, mục 14.5). Payload chỉ có mã, không có nhan đề sách. */
export interface CirculationEvents {
  /** subject: loans/<mã lượt mượn> */
  'vn.edu.unilib.loan.created.v1': { personCode: string | null; dueAt: string };
  /** subject: loans/<mã lượt mượn> */
  'vn.edu.unilib.loan.returned.v1': { personCode: string | null };
  /** subject: holds/<mã đặt trước> */
  'vn.edu.unilib.hold.ready.v1': { personCode: string | null; pickupUntil: string };
  /** subject: loans/<mã lượt mượn>. Số tiền là đồng, số nguyên. */
  'vn.edu.unilib.fee.assessed.v1': { kind: 'fine' | 'lost_fee'; amount: number };
  /** subject: patrons/<mã hồ sơ> */
  'vn.edu.unilib.fee.settled.v1': { kind: 'payment' | 'waiver'; amount: number };
}
