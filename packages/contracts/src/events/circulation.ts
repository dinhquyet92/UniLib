/** Sự kiện của module circulation (docs/14-muon-tra.md, mục 14.5). Payload chỉ có mã, không có tên người hay nhan đề sách. */

/** Người mượn. `personId` là mã nội bộ, webhook bỏ đi; `personCode` là null nếu hồ sơ chưa có mã sinh viên, cán bộ. */
interface Who {
  personId: string;
  personCode: string | null;
}

export interface CirculationEvents {
  /** subject: loans/<mã lượt mượn> */
  'vn.edu.unilib.loan.created.v1': Who & { dueAt: string };
  /** subject: loans/<mã lượt mượn> */
  'vn.edu.unilib.loan.returned.v1': Who;
  /** subject: loans/<mã lượt mượn> */
  'vn.edu.unilib.loan.renewed.v1': Who & { dueAt: string };
  /** subject: loans/<mã lượt mượn>. Trước hạn `remindDays` ngày theo luật mượn; mỗi hạn trả phát một lần. */
  'vn.edu.unilib.loan.due_soon.v1': Who & { loanId: string; dueAt: string; daysLeft: number };
  /** subject: loans/<mã lượt mượn>. Mỗi hạn trả phát một lần. */
  'vn.edu.unilib.loan.overdue.v1': Who & { loanId: string; dueAt: string; daysOverdue: number };
  /** subject: holds/<mã đặt trước> */
  'vn.edu.unilib.hold.ready.v1': Who & { pickupUntil: string };
  /** subject: holds/<mã đặt trước> */
  'vn.edu.unilib.hold.expired.v1': Who;
  /** subject: overrides/<mã yêu cầu ghi đè> */
  'vn.edu.unilib.override.approved.v1': Who & { overrideId: string };
  /** subject: loans/<mã lượt mượn>. Số tiền là đồng, số nguyên. */
  'vn.edu.unilib.fee.assessed.v1': Who & { kind: 'fine' | 'lost_fee'; amount: number };
  /** subject: patrons/<mã hồ sơ> */
  'vn.edu.unilib.fee.settled.v1': Who & { kind: 'payment' | 'waiver'; amount: number };
}
