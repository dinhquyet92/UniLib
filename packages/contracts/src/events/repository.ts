/** Sự kiện của module repository (docs/13-nop-duyet-luan-van.md). Payload chỉ có mã, không có nhan đề. */
export interface RepositoryEvents {
  /** subject: submissions/<mã bản nộp> */
  'vn.edu.unilib.submission.approved.v1': { submissionId: string; personCode: string | null; approvedAt: string };
  /** subject: submissions/<mã bản nộp>. Mỗi lần bản nộp chuyển trạng thái, trừ bản nháp chưa nộp. advisorCode: mã giảng viên hướng dẫn. */
  'vn.edu.unilib.submission.state_changed.v1': {
    submissionId: string;
    personCode: string | null;
    advisorCode: string | null;
    state: 'submitted' | 'advisor_review' | 'unit_review' | 'library_review' | 'changes_requested' | 'approved' | 'published' | 'rejected';
  };
  /**
   * subject: submissions/<mã bản nộp>. Toàn văn đã công khai liên tục đủ thời gian theo quy tắc của trường; phát đúng một lần.
   * Chỉ có mã: UniLib không kết luận điều kiện cấp bằng, bên nhận tự xét.
   */
  'vn.edu.unilib.submission.public_period_met.v1': { submissionId: string; personCode: string | null };
}
