/**
 * Các vai trò quản trị trường cấp được ở màn hình phân quyền (docs/18, mục 18.4). Thêm vai trò mới cho một phần của UniLib
 * thì thêm vào đây, nếu không thì chỉ cấp được bằng SQL. perLibrary: giới hạn được trong một cơ sở.
 */
export const ROLES = {
  cataloger: { label: 'Biên mục', perLibrary: true, about: 'Nhập, sửa, công bố biểu ghi và bản in; tải tài liệu số và đặt quyền đọc.' },
  circulation_desk: { label: 'Quầy mượn trả', perLibrary: true, about: 'Cho mượn, nhận trả, gia hạn, thu phí ở quầy.' },
  circulation_manager: { label: 'Quản lý mượn trả', perLibrary: false, about: 'Như quầy mượn trả ở mọi cơ sở, thêm sửa luật mượn và miễn giảm phí.' },
  repository_manager: { label: 'Thủ thư kho số', perLibrary: false, about: 'Duyệt và công bố luận văn, khoá luận nộp lên.' },
  course_reserves: { label: 'Học liệu theo học phần', perLibrary: false, about: 'Nhập học phần, đề cương và đối chiếu học liệu với kho.' },
  patron_records: { label: 'Quản lý tài khoản bạn đọc', perLibrary: false, about: 'Xử lý tài khoản đăng nhập chưa khớp mã sinh viên, cán bộ.' },
  tenant_admin: { label: 'Quản trị trường', perLibrary: false, about: 'Nhận diện, danh mục khoa, đăng nhập, phân quyền. Không kèm quyền xem bạn đọc hay biểu ghi.' },
} as const satisfies Record<string, { label: string; perLibrary: boolean; about: string }>;

export type Role = keyof typeof ROLES;
export const ADMIN: Role = 'tenant_admin';
export const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(ROLES, value);
