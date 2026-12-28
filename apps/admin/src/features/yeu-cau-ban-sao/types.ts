export type Tab = 'pending' | 'approved' | 'declined' | 'expired';
export interface CopyRequest {
  readonly id: string;
  readonly state: Tab | 'revoked';
  readonly person: { readonly name: string; readonly code: string | null };
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  /** null: đã xoá theo hạn lưu. */
  readonly reason: string | null;
  readonly createdAt: string;
  readonly embargoUntil: string | null;
  readonly readOnly: boolean;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly validUntil: string | null;
  readonly downloadsLeft: number | null;
  readonly declineReason: string | null;
}
export interface Defaults { readonly days: number; readonly downloads: number; readonly maxDays: number; readonly maxDownloads: number }
export interface Inbox {
  readonly enabled: boolean;
  readonly counts: Record<Tab, number>;
  readonly requests: CopyRequest[];
  readonly next: string | null;
  readonly defaults: Defaults;
}

/** Tên thẻ lọc, và câu khi thẻ đó rỗng. */
export const TABS: Record<Tab, readonly [string, string]> = {
  pending: ['Chờ', 'Không có yêu cầu đang chờ.'],
  approved: ['Đã duyệt', 'Không có bản sao nào đang tải được.'],
  declined: ['Từ chối', 'Chưa từ chối yêu cầu nào.'],
  expired: ['Hết hạn', 'Chưa có bản sao nào hết hạn hay bị thu hồi.'],
};
