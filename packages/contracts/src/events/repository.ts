/** Sự kiện của module repository (docs/13-nop-duyet-luan-van.md). Payload chỉ có mã, không có nhan đề. */
export interface RepositoryEvents {
  /** subject: submissions/<mã bản nộp> */
  'vn.edu.unilib.submission.approved.v1': { submissionId: string; personCode: string | null; approvedAt: string };
  /** subject: submissions/<mã bản nộp>. Mỗi lần bản nộp chuyển trạng thái, trừ bản nháp chưa nộp. advisorCode: mã giảng viên hướng dẫn. */
  'vn.edu.unilib.submission.state_changed.v1': {
    submissionId: string;
    personCode: string | null;
    advisorCode: string | null;
    state: 'submitted' | 'advisor_review' | 'library_review' | 'changes_requested' | 'approved' | 'published' | 'rejected';
  };
}
