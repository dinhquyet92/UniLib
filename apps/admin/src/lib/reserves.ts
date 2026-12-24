// Học liệu theo học phần (docs/13): kiểu dữ liệu, chữ hiển thị và cách gửi từ trình duyệt.
import type { Problem, Sent } from './send';

export type Requirement = 'textbook' | 'required' | 'recommended';
export type ItemState = 'found' | 'suggested' | 'missing';
export type FeedKind = 'sections' | 'enrolments' | 'readings';

export interface Card {
  readonly id: string;
  readonly title: string;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly visibility: string;
  readonly isbn: string[];
}
export interface Citation {
  readonly title: string;
  readonly authors: string[];
  readonly year: number | null;
  readonly publisher: string | null;
  readonly isbn: string[];
}
export interface ReadingItem {
  readonly id: string;
  readonly requirement: Requirement;
  readonly week: number | null;
  readonly locator: string | null;
  readonly citation: Citation | null;
  readonly state: ItemState;
  readonly matchedBy: 'isbn' | 'librarian' | null;
  readonly instance: Card | null;
  readonly suggestion: Card | null;
  readonly holdings: { copies: number; seats: number; unlimited: boolean } | null;
  readonly need: number | null;
  readonly short: boolean;
}
export interface CourseRow {
  readonly id: string;
  readonly code: string;
  readonly title: Record<string, string>;
  readonly orgUnit: string | null;
  readonly sections: number;
  readonly learners: number;
  readonly found: number;
  readonly suggested: number;
  readonly missing: number;
  readonly short: number;
}

export const REQUIREMENT: Record<Requirement, string> = { textbook: 'Giáo trình', required: 'Bắt buộc', recommended: 'Tham khảo' };
export const STATE: Record<ItemState, string> = { found: 'Đã có', suggested: 'Gợi ý, chờ xem', missing: 'Chưa có' };
export const STATE_TAG: Record<ItemState, string> = { found: 'public', suggested: 'staff', missing: 'error' };

/** Cột của từng loại tệp, đúng thứ tự trong tệp mẫu. */
export const FEEDS: Record<FeedKind, { label: string; hint: string; columns: [string, string, boolean][]; sample: string[] }> = {
  sections: {
    label: 'Học phần và lớp học phần',
    hint: 'Nhập trước tiên. Mã đã có thì cập nhật, không xoá học phần hay lớp nào.',
    columns: [
      ['ma_hoc_phan', 'Mã học phần', true], ['ten_hoc_phan', 'Tên tiếng Việt', true], ['ten_tieng_anh', 'Tên tiếng Anh', false],
      ['khoa', 'Mã khoa, viện', false], ['ma_lop_hoc_phan', 'Mã lớp trong Quản lý đào tạo', true], ['hoc_ky', 'Học kỳ, ví dụ 2026-2027.1', true],
      ['tu_ngay', 'Ngày bắt đầu', true], ['den_ngay', 'Ngày kết thúc', true], ['si_so', 'Sĩ số dự kiến', false],
    ],
    sample: ['MAT101,Giải tích 1,Calculus 1,TOAN,MAT101-01,2026-2027.1,2026-09-07,2026-12-27,120'],
  },
  enrolments: {
    label: 'Danh sách lớp',
    hint: 'Với mỗi lớp có trong tệp, tệp là danh sách đầy đủ: người không có trong tệp bị bỏ khỏi lớp.',
    columns: [
      ['ma_lop_hoc_phan', 'Mã lớp, phải có từ tệp học phần', true], ['ma_so', 'Mã sinh viên hoặc cán bộ', true], ['ho_ten', 'Họ tên', true],
      ['email', 'Email', false], ['vai_tro', 'sinh_vien, giang_vien hoặc tro_giang', false],
    ],
    sample: ['MAT101-01,20260001,Nguyễn Văn An,an.nv@sv.truong.edu.vn,sinh_vien', 'MAT101-01,CB0012,Trần Thị Bình,,giang_vien'],
  },
  readings: {
    label: 'Danh mục tài liệu (đề cương)',
    hint: 'Mỗi dòng một tài liệu. Hệ thống đối chiếu với kho ngay khi xem trước.',
    columns: [
      ['ma_hoc_phan', 'Mã học phần', true], ['loai', 'giao_trinh, bat_buoc hoặc tham_khao', false], ['tuan', 'Tuần, 1 tới 60', false],
      ['nhan_de', 'Nhan đề như trong đề cương', true], ['tac_gia', 'Tác giả, cách nhau bằng dấu chấm phẩy', false], ['nam', 'Năm xuất bản', false],
      ['nha_xuat_ban', 'Nhà xuất bản', false], ['isbn', 'ISBN', false], ['vi_tri', 'Chương, trang cần đọc', false],
    ],
    sample: ['MAT101,giao_trinh,1,Giải tích 1,Nguyễn Đình Trí,2020,Giáo dục Việt Nam,,Chương 1'],
  },
};

export const courseTitle = (title: Record<string, string>) => title.vi ?? title.en ?? '';
export const byline = (card: { authors: readonly string[]; publishedYear?: number | null; year?: number | null }) =>
  [card.authors.slice(0, 3).join('; ') + (card.authors.length > 3 ? '…' : ''), card.publishedYear ?? card.year].filter(Boolean).join(' · ');

/** Gọi API học liệu qua máy chủ của ứng dụng này. Không bao giờ ném. */
export async function sendReserves<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: object | Blob): Promise<Sent<T>> {
  try {
    const file = body instanceof Blob;
    const response = await fetch(`/api/hoc-lieu/${path}`, {
      method,
      headers: { 'x-unilib': '1', ...(body && { 'content-type': file ? 'application/octet-stream' : 'application/json' }) },
      ...(body && { body: file ? body : JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data: data as T } : { ok: false, problem: { ...data, status: response.status } as Problem };
  } catch {
    return { ok: false, problem: { status: 0 } };
  }
}
