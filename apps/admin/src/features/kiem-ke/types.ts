export const INVENTORY_CLERK = 'inventory_clerk';

export type Kind = 'missing' | 'misplaced' | 'wrong_library' | 'on_loan' | 'reserved' | 'lost_found' | 'unknown';

/** Tên loại chênh lệch và việc nên làm. */
export const KINDS: Record<Kind, [label: string, todo: string]> = {
  missing: ['Không thấy trên kệ', 'Tìm lại; không thấy thì báo mất ở quầy'],
  misplaced: ['Sai kệ', 'Xếp về đúng kệ'],
  wrong_library: ['Sách của cơ sở khác', 'Gửi về cơ sở của sách'],
  on_loan: ['Sổ ghi đang cho mượn', 'Nhận trả ở quầy'],
  reserved: ['Đang giữ cho người đặt trước', 'Đưa về kệ sách chờ lấy'],
  lost_found: ['Đã ghi mất hoặc thanh lý', 'Sửa tình trạng bản in ở biên mục'],
  unknown: ['Mã không có trong hệ thống', 'Biên mục cuốn này'],
};

export interface Library {
  readonly id: string;
  readonly code: string;
  readonly name: Record<string, string>;
}
export interface Session {
  readonly id: string;
  readonly library: Record<string, string>;
  readonly name: string;
  readonly shelfPrefix: string | null;
  readonly startedAt: string;
  readonly closedAt: string | null;
}
export interface SessionRow extends Session {
  readonly scanned: number;
  readonly findings: number;
}
export interface Scanned {
  readonly code: string;
  readonly title: string | null;
  readonly shelf: string | null;
  readonly expectedShelf: string | null;
  readonly kind: Kind | null;
}
export interface Finding {
  readonly kind: Kind;
  readonly code: string;
  readonly title: string | null;
  readonly callNumber: string | null;
  readonly expectedShelf: string | null;
  readonly foundShelf: string | null;
}
export interface SessionView {
  readonly session: Session;
  readonly progress: { readonly scanned: number; readonly expected: number; readonly found: number };
  readonly recent: readonly Scanned[];
  readonly counts: Partial<Record<Kind, number>>;
  readonly findings: readonly Finding[];
}
