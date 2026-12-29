/**
 * Sự kiện của module ill (docs/dac-ta/ill-nhan-authority.md, mục 3.1.3), chỉ cho yêu cầu mượn hộ bạn đọc. Payload chỉ có mã,
 * không có nhan đề: bạn đọc nhờ mượn gì là dữ liệu nhạy cảm.
 */
interface Mine {
  requestId: string;
  /** Mã nội bộ, webhook bỏ đi. */
  personId: string;
}

export interface IllEvents {
  /** subject: ill-requests/<mã yêu cầu>, như mọi sự kiện dưới đây. */
  'vn.edu.unilib.ill.requested.v1': Mine;
  /** Sách hay bản sao đã tới quầy. */
  'vn.edu.unilib.ill.received.v1': Mine;
  /** Còn 2 ngày tới hạn trả đối tác; mỗi hạn phát một lần. */
  'vn.edu.unilib.ill.due_soon.v1': Mine;
  /** Mỗi hạn phát một lần. */
  'vn.edu.unilib.ill.overdue.v1': Mine;
}
