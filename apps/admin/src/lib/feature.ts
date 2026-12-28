/**
 * Mỗi tính năng tự khai chỗ của mình ở src/features/<tên>/feature.ts. scripts/gen-registry.mjs gom lại thành
 * features.generated.ts, nên thêm tính năng là thêm thư mục, không sửa menu hay trang chủ (docs/quy-trinh-song-song.md).
 */
/** Nhóm ở menu trái (docs/dac-ta/giao-dien-thong-nhat.md mục 5.1). Thứ tự nhóm cố định ở đây, không tự đổi theo tính năng. */
export const NAV_GROUPS = [
  { id: 'kho', label: 'Kho tài liệu' },
  { id: 'luu-thong', label: 'Lưu thông' },
  { id: 'bo-sung', label: 'Bổ sung và tài nguyên' },
  { id: 'luan-van', label: 'Luận văn và học liệu' },
  { id: 'bao-cao', label: 'Báo cáo' },
  { id: 'quan-tri', label: 'Quản trị' },
] as const;
export type NavGroup = (typeof NAV_GROUPS)[number]['id'];

export interface Feature {
  /** Các mục ở menu trái. Ẩn theo vai trò chỉ để gọn; API vẫn tự xét quyền. */
  readonly nav: readonly {
    readonly href: string;
    readonly label: string;
    readonly roles: readonly string[];
    /** Nhóm của mục. Bắt buộc: thiếu thì không biên dịch được. */
    readonly group: NavGroup;
    /** Thứ tự trong nhóm. Để cách nhau để chèn thêm được. */
    readonly order: number;
  }[];
  /** Đăng nhập xong thì mở trang này, nếu người dùng có vai trò. Có nhiều chỗ thì mở chỗ có order nhỏ nhất. */
  readonly home?: {
    readonly href: string;
    readonly roles: readonly string[];
    readonly order: number;
    /** Tên việc, cho câu "chưa được phân quyền ..." */
    readonly work: string;
  };
}

interface Holder {
  readonly roles: readonly { readonly role: string }[];
}
export const byOrder = (a: { readonly order: number }, b: { readonly order: number }) => a.order - b.order;
export const holds = (user: Holder, roles: readonly string[]) => user.roles.some(({ role }) => roles.includes(role));
