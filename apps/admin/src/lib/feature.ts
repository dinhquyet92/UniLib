/**
 * Mỗi tính năng tự khai chỗ của mình ở src/features/<tên>/feature.ts. scripts/gen-registry.mjs gom lại thành
 * features.generated.ts, nên thêm tính năng là thêm thư mục, không sửa menu hay trang chủ (docs/quy-trinh-song-song.md).
 */
export interface Feature {
  /** Các mục ở menu trái. Ẩn theo vai trò chỉ để gọn; API vẫn tự xét quyền. */
  readonly nav: readonly {
    readonly href: string;
    readonly label: string;
    readonly roles: readonly string[];
    /** Thứ tự trong cả menu. Để cách nhau để chèn thêm được. */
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
