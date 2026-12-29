// Hạn chế công bố và thời gian công khai toàn văn (docs/dac-ta/phap-ly-vn.md mục 3.6): kiểu dữ liệu và lời thường.
export type Kind = 'fulltext' | 'hidden';
export type RestrictionState = 'proposed' | 'confirmed' | 'active' | 'declined' | 'cancelled' | 'lifted';
export const KINDS: Record<Kind, { label: string; hint: string }> = {
  fulltext: { label: 'Chỉ khoá toàn văn', hint: 'Bạn đọc vẫn thấy nhan đề và tóm tắt, không ai đọc được tệp.' },
  hidden: { label: 'Ẩn cả biểu ghi', hint: 'Không hiện ở đâu cả. Người không có quyền chỉ thấy “Đề tài hạn chế”.' },
};
export const RESTRICTION_STATES: Record<RestrictionState, string> = {
  proposed: 'Chờ giảng viên hướng dẫn xác nhận', confirmed: 'Chờ quyết định', active: 'Đang hạn chế',
  declined: 'Không chấp nhận', cancelled: 'Người nộp đã rút', lifted: 'Đã gỡ',
};
export type Tab = 'pending' | 'active' | 'closed';
export const TABS: Record<Tab, string> = { pending: 'Đang chờ', active: 'Đang hạn chế', closed: 'Đã xong' };

export interface Restriction {
  readonly id: string;
  readonly instanceId: string;
  readonly submissionId: string | null;
  readonly title: string;
  readonly kind: Kind;
  readonly state: RestrictionState;
  readonly basis: string;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  readonly overdue: boolean;
  readonly stopped: boolean;
  readonly requestedBy: string;
  readonly requestedAt: string;
  readonly confirmedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly liftRequestedBy: string | null;
  readonly liftRequestedAt: string | null;
  readonly liftReason: string | null;
  readonly liftedBy: string | null;
  readonly liftedAt: string | null;
  readonly version: number;
  readonly can: { readonly decide: boolean; readonly change: boolean; readonly requestLift: boolean; readonly lift: boolean };
}
export interface RestrictionList {
  readonly today: string;
  readonly counts: Readonly<Record<Tab, number>> & { readonly overdue: number };
  readonly restrictions: Restriction[];
}
/** Phần hiện trong màn hình một bản nộp. basis, documentRef, note là null khi người xem không có vai trò tài liệu hạn chế. */
export interface SubmissionRestriction {
  readonly id: string;
  readonly kind: Kind;
  readonly state: RestrictionState;
  readonly basis: string | null;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  readonly note: string | null;
}

export interface PublicationRule {
  readonly id: string;
  readonly degree: string;
  readonly effectiveFrom: string;
  readonly months: number;
  readonly minDays: number;
  readonly basis: string;
  readonly verified: boolean;
  readonly enabled: boolean;
  readonly version: number;
}
export interface RuleList { readonly today: string; readonly rules: PublicationRule[] }

export type PeriodStatus = 'not_counted' | 'counting' | 'met' | 'not_applicable';
export interface PeriodView {
  readonly status: PeriodStatus;
  readonly reason: 'met' | 'counting' | 'degree' | 'before_rule' | 'missing_notice' | 'not_published' | 'restricted' | 'guest_blocked' | 'waiting';
  readonly admissionNoticeOn: string | null;
  readonly rule: PublicationRule | null;
  readonly openedAt: string | null;
  readonly dueAt: string | null;
  readonly daysLeft: number | null;
  readonly metAt: string | null;
  readonly interruptions: { readonly openedAt: string; readonly closedAt: string; readonly reason: 'not_public' | 'restricted' | 'out_of_scope' }[];
}
export const PERIOD_STATES: Record<PeriodStatus, string> = {
  not_counted: 'Chưa đếm', counting: 'Đang đếm', met: 'Đủ thời gian', not_applicable: 'Không áp dụng',
};
export const PERIOD_TONES: Record<PeriodStatus, string> = { not_counted: 'staff', counting: 'staff', met: 'public', not_applicable: '' };
export const PERIOD_REASONS: Record<PeriodView['reason'], string> = {
  met: 'Toàn văn đã công khai liên tục đủ thời gian. Kết luận này không đổi nữa.',
  counting: 'Khách không đăng nhập đang đọc được trọn toàn văn. Nếu bị gián đoạn thì đếm lại từ đầu.',
  degree: 'Trường không đặt quy tắc thời gian công khai cho bậc này.',
  before_rule: 'Khoá này có thông báo tuyển sinh trước ngày quy tắc bắt đầu áp dụng.',
  missing_notice: 'Chưa biết ngày thông báo tuyển sinh của khoá. Hãy hỏi người nộp hoặc phòng đào tạo, đừng đoán.',
  not_published: 'Bản nộp chưa công bố.',
  restricted: 'Tài liệu đang bị hạn chế công bố.',
  guest_blocked: 'Khách chưa đọc được toàn văn nên chưa tính ngày. Quyền đọc “chỉ thành viên trường” không đủ, phải chọn mức mở cho mọi người.',
  waiting: 'Toàn văn đã mở cho mọi người. Hệ thống bắt đầu tính trong vài phút nữa.',
};
export const INTERRUPTIONS: Record<PeriodView['interruptions'][number]['reason'], string> = {
  not_public: 'khách không đọc được toàn văn', restricted: 'bị hạn chế công bố', out_of_scope: 'đổi quy tắc hoặc ngày thông báo tuyển sinh',
};

export const day = (iso: string) => iso.split('-').reverse().join('/');
export const spanOf = (rule: PublicationRule) => `${rule.months} tháng và ít nhất ${rule.minDays} ngày, lấy mốc muộn hơn`;
