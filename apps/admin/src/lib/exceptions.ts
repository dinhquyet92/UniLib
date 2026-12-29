// Căn cứ ngoại lệ bản quyền (docs/dac-ta/phap-ly-vn.md, mục 3.10): kiểu dữ liệu và lời thường.
export type ExceptionKind = 'preservation' | 'partial_copy' | 'library_network' | 'accessible';
export const EXCEPTION_KINDS: Record<ExceptionKind, { label: string; hint: string }> = {
  preservation: { label: 'Sao để bảo quản', hint: 'Bản sao lưu trữ, chỉ nhân viên có nhiệm vụ dùng. Không mở cho bạn đọc.' },
  partial_copy: { label: 'Sao một phần để nghiên cứu, học tập', hint: 'Chỉ ghi nhận việc sao tại quầy. Không mở đọc trực tuyến.' },
  library_network: { label: 'Liên thông giữa các thư viện', hint: 'Đọc trên trang, số người đọc cùng lúc không quá số bản các thư viện nắm giữ.' },
  accessible: { label: 'Bản dễ tiếp cận cho người khuyết tật', hint: 'Chưa mở được trên hệ thống vì chưa có cách xác nhận người đủ điều kiện.' },
};
export type ExceptionTab = 'pending' | 'approved' | 'closed' | 'review';
export const EXCEPTION_TABS: Record<ExceptionTab, string> = { pending: 'Chờ duyệt', approved: 'Đã duyệt', closed: 'Đã xong', review: 'Cần rà lại' };
export const EXCEPTION_STATES = { proposed: 'Chờ duyệt', approved: 'Đã duyệt', declined: 'Không duyệt', revoked: 'Đã thu hồi' } as const;

export interface KindView { readonly kind: ExceptionKind; readonly documentRef: string | null; readonly active: boolean; readonly approvedAt: string | null }
export interface LicenceException {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly kind: ExceptionKind;
  readonly state: keyof typeof EXCEPTION_STATES;
  readonly checkedBy: string;
  readonly checkedOn: string;
  readonly evidence: string;
  readonly copies: number | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly revokedBy: string | null;
  readonly revokedAt: string | null;
  readonly revokeReason: string | null;
  readonly version: number;
  readonly can: { readonly decide: boolean; readonly revoke: boolean };
}
export interface LegacyOpen {
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly level: string;
  readonly licenceName: string;
  readonly concurrentLimit: number | null;
}
export interface ExceptionList {
  readonly today: string;
  readonly officer: boolean;
  readonly kinds: KindView[];
  readonly counts: Readonly<Record<ExceptionTab, number>>;
  readonly exceptions: LicenceException[];
  readonly review: LegacyOpen[];
}
export interface RecordDocuments { readonly instanceId: string; readonly title: string; readonly documents: { readonly objectId: string; readonly label: string }[] }
