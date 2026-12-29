/**
 * Nơi duy nhất quyết định ai được đọc tài liệu số nào (docs/05-bao-mat.md, mục 5.2).
 * Hàm thuần, không chạm CSDL. Phải khớp với view access.online_object mà tìm kiếm dùng cho
 * nhãn "đọc được ngay"; bài thử decide.test.ts so hai bên trên mọi tổ hợp.
 */
export type Level = 'open' | 'authenticated' | 'read_online' | 'controlled_loan' | 'closed';
export type Action = 'read' | 'download';

export interface Subject {
  readonly signedIn: boolean;
  /** null: khách, kể cả đã đăng nhập nhưng chưa nối với hồ sơ của trường. */
  readonly personId: string | null;
  readonly affiliations: readonly string[];
  readonly courseIds: readonly string[];
}

export const ANONYMOUS: Subject = { signedIn: false, personId: null, affiliations: [], courseIds: [] };

export interface Resource {
  readonly published: boolean;
  /** null: chưa có chính sách, nghĩa là không ai đọc. */
  readonly level: Level | null;
  readonly hasFile: boolean;
  /** Ngày YYYY-MM-DD. Giấy phép: từ ngày (gồm) tới ngày (không gồm); null là không giới hạn. */
  readonly licenceFrom: string | null;
  readonly licenceUntil: string | null;
  readonly embargoUntil: string | null;
  /** null: không giới hạn. Danh sách rỗng: không nhóm nào. */
  readonly affiliations: readonly string[] | null;
  readonly courseIds: readonly string[] | null;
  readonly onsiteOnly: boolean;
  readonly allowDownload: boolean;
  /**
   * Người đang xem là người duyệt bản nộp chứa tài liệu này, và bản nộp còn chờ họ (docs/13). Đọc thử được dù chưa
   * công bố và chưa có quyền đọc; không tải về được.
   */
  readonly reviewing: boolean;
  /** Biểu ghi đang có hạn chế công bố còn hiệu lực (docs/dac-ta/phap-ly-vn.md, mục 3.6): không ai đọc theo đường thường. */
  readonly restricted: boolean;
  /** Người đang xem có vai trò repository_restricted còn hiệu lực. Chỉ có tác dụng với tài liệu hạn chế, khi đọc thử. */
  readonly cleared: boolean;
  /**
   * Người đang xem có yêu cầu bản sao đã được thủ thư duyệt cho đúng tệp này, còn hạn và còn lượt
   * (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md). Chỉ có tác dụng khi tải về.
   */
  readonly exception: boolean;
  /** Số người đọc cùng lúc. Chỉ dùng cho controlled_loan. */
  readonly copies: { readonly limit: number | null; readonly inUse: number; readonly mine: boolean };
}

export interface Context {
  /** Ngày theo giờ Việt Nam. */
  readonly today: string;
  readonly onsite: boolean;
  readonly pagesPerHour: number;
}

export type ReasonCode =
  | 'ok'
  | 'withdrawn'
  | 'closed'
  | 'licence_not_started'
  | 'licence_expired'
  | 'embargo'
  | 'sign_in'
  | 'not_member'
  | 'affiliation'
  | 'course'
  | 'offsite'
  | 'no_copies'
  | 'no_download';

export type Obligation =
  | { readonly kind: 'watermark' }
  | { readonly kind: 'no_download' }
  | { readonly kind: 'max_pages_per_hour'; readonly value: number };

export interface Decision {
  readonly allow: boolean;
  readonly reason: ReasonCode;
  readonly obligations: readonly Obligation[];
}

const deny = (reason: ReasonCode): Decision => ({ allow: false, reason, obligations: [] });
const overlap = (wanted: readonly string[], own: readonly string[]) => wanted.some((item) => own.includes(item));

/** Đọc thử khi duyệt còn được không: tài liệu hạn chế thì chỉ người có vai trò repository_restricted, kể cả GVHD cũng không. */
export const mayReview = ({ reviewing, restricted, cleared }: Pick<Resource, 'reviewing' | 'restricted' | 'cleared'>): boolean =>
  reviewing && (!restricted || cleared);

/** Kiểm lần lượt, sai một bước là từ chối. Thứ tự quyết định lý do bạn đọc nhìn thấy. */
export function decide(subject: Subject, action: Action, resource: Resource, context: Context): Decision {
  const { level, copies } = resource;
  const { today } = context;

  // Chỉ mở đúng một việc: đọc trên trang, có dấu mờ. Mọi trường hợp khác đi tiếp các bước như cũ.
  if (mayReview(resource) && action === 'read' && subject.personId !== null && resource.hasFile) {
    return {
      allow: true,
      reason: 'ok',
      obligations: [{ kind: 'watermark' }, { kind: 'no_download' }, { kind: 'max_pages_per_hour', value: context.pagesPerHour }],
    };
  }
  if (!resource.published) return deny('withdrawn');
  if (resource.restricted || level === null || level === 'closed' || !resource.hasFile) return deny('closed');

  if (resource.licenceFrom !== null && today < resource.licenceFrom) return deny('licence_not_started');
  if (resource.licenceUntil !== null && today >= resource.licenceUntil) return deny('licence_expired');
  // Bỏ qua embargo, nhóm, học phần và nơi đọc, cho đúng một việc: tải về. Giấy phép cấm tải thì ngoại lệ không mở được.
  if (resource.exception && action === 'download' && subject.personId !== null && resource.allowDownload) {
    return { allow: true, reason: 'ok', obligations: [] };
  }
  if (resource.embargoUntil !== null && today < resource.embargoUntil) return deny('embargo');

  if (level !== 'open' || resource.affiliations !== null || resource.courseIds !== null) {
    if (!subject.signedIn) return deny('sign_in');
    if (subject.personId === null) return deny('not_member');
  }
  if (resource.affiliations !== null && !overlap(resource.affiliations, subject.affiliations)) return deny('affiliation');
  if (resource.courseIds !== null && !overlap(resource.courseIds, subject.courseIds)) return deny('course');
  if (resource.onsiteOnly && !context.onsite) return deny('offsite');
  if (level === 'controlled_loan' && !copies.mine && copies.limit !== null && copies.inUse >= copies.limit) {
    return deny('no_copies');
  }

  const downloadable = level === 'open' || (level === 'authenticated' && resource.allowDownload);
  if (action === 'download' && !downloadable) return deny('no_download');

  const obligations: Obligation[] = [];
  if (level !== 'open') obligations.push({ kind: 'watermark' });
  if (!downloadable) obligations.push({ kind: 'no_download' });
  if (level !== 'open') obligations.push({ kind: 'max_pages_per_hour', value: context.pagesPerHour });
  return { allow: true, reason: 'ok', obligations };
}
