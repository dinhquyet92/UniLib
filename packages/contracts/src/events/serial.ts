/** Sự kiện của module serial (docs/dac-ta/serials-bo-sung.md, mục 3.6). Không có nhan đề tạp chí; thời gian dạng yyyy-mm-dd. */
export interface SerialEvents {
  /** subject: serials/<mã đăng ký>. Phát đúng một lần khi số chuyển từ "chờ nhận" sang "chậm". */
  'vn.edu.unilib.serial.issue_late.v1': { subscriptionId: string; issueId: string; expectedOn: string; daysLate: number };
  /** subject: serials/<mã đăng ký>. Phát mỗi lần nhận một số. */
  'vn.edu.unilib.serial.issue_arrived.v1': { subscriptionId: string; issueId: string; receivedOn: string };
}
