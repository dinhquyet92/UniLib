export type IssueKind = 'not_found' | 'conflict';
export type Resolution = 'linked' | 'relinked' | 'auto_linked' | 'dismissed';

export interface PersonCard {
  readonly name: string;
  readonly code: string;
  readonly status: string;
  readonly linked: boolean;
  readonly staff: boolean;
}

export interface Issue {
  readonly id: string;
  readonly kind: IssueKind;
  readonly code: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly attempts: number;
  readonly owner: PersonCard | null;
  readonly resolution: Resolution | null;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
  readonly person: { readonly name: string; readonly code: string | null } | null;
  readonly note: string | null;
}

export const ROLE = 'patron_records';

export const STATUS: Record<string, string> = {
  active: 'đang hoạt động', suspended: 'đang bị khoá', departed: 'đã rời trường', erased: 'đã xoá thông tin',
};

export const RESOLUTION: Record<Resolution, string> = {
  linked: 'Đã nối với hồ sơ',
  relinked: 'Đã chuyển hồ sơ sang tài khoản này',
  auto_linked: 'Tự nối được ở lần đăng nhập sau',
  dismissed: 'Đã đóng, không nối',
};
