import { maskGroups, SMALL } from '../analytics/public/report-kit.js';
import type { Facts } from './facts.js';
import { total } from './indicators.js';

export interface AnnualRow {
  readonly section: string;
  readonly label: string;
  /** null: chưa có số liệu, hoặc nhóm dưới 5 người (hidden). */
  readonly value: number | null;
  readonly hidden: boolean;
  readonly unit: string;
  readonly source: string;
}

const PEOPLE: Record<string, string> = {
  undergraduate: 'Sinh viên đại học', postgraduate: 'Học viên sau đại học', lecturer: 'Giảng viên', staff: 'Cán bộ, nhân viên', alumni: 'Cựu sinh viên', guest: 'Khách',
};

/**
 * Báo cáo năm (Luật Thư viện, Điều 39 khoản 7). CHƯA tìm thấy mẫu chính thức cho thư viện đại học, nên các dòng dưới đây là đề xuất
 * (docs/dac-ta/phap-ly-vn.md, mục 3.7), chờ trường và cơ quan nhận báo cáo chốt.
 */
export function annualRows(facts: Facts): AnnualRow[] {
  const row = (section: string, label: string, value: number | null, unit: string, source: string, hidden = false): AnnualRow => ({ section, label, value, hidden, unit, source });
  const { holdings, facilities } = facts;
  const now = `Đếm ngày ${facts.today}`;
  const typed = 'Nhập tay theo cơ sở';
  return [
    row('Vốn tài liệu', 'Đầu tài liệu in', holdings.titles, 'tên', now),
    row('Vốn tài liệu', 'Bản in đang lưu hành', holdings.copies, 'bản', now),
    row('Vốn tài liệu', 'Đầu tài liệu số có tệp đọc', holdings.digitalTitles, 'tên', now),
    row('Vốn tài liệu', 'Khoá luận, luận văn, luận án đã công bố', holdings.theses, 'tên', now),
    ...maskGroups(facts.people).map(({ kind, count }) =>
      row('Người dùng', PEOPLE[kind] ?? kind, count, 'người', `Hồ sơ còn hiệu lực ngày ${facts.until}; một người có thể thuộc nhiều nhóm`, count === null)),
    row('Người dùng', 'Sinh viên có tên trong lớp của năm', facts.learners, 'người', 'Danh sách lớp', facts.learnersHidden),
    row('Sử dụng', 'Lượt mượn', facts.loans, 'lượt', `Từ 01/01 tới ${facts.until}`),
    row('Sử dụng', 'Lượt đọc, tải online', facts.online, 'lượt', `Từ 01/01 tới ${facts.until}`),
    row('Cơ sở vật chất', 'Chỗ ngồi', total(facilities, (f) => f.seats), 'chỗ', typed),
    row('Cơ sở vật chất', 'Diện tích phòng đọc', total(facilities, (f) => f.readingArea), 'm²', typed),
    row('Cơ sở vật chất', 'Diện tích kho đóng', total(facilities, (f) => f.closedArea), 'm²', typed),
    row('Cơ sở vật chất', 'Diện tích kho mở', total(facilities, (f) => f.openArea), 'm²', typed),
    row('Nhân sự', 'Người làm thư viện', total(facilities, (f) => f.staff), 'người', typed),
    row('Kinh phí', 'Kinh phí hoạt động', total(facilities, (f) => f.budget), 'đồng', typed),
    row('Kinh phí', 'Tiền mua tài liệu đã nhận', facts.spent, 'đồng', 'Phần Bổ sung'),
  ];
}
export const HIDDEN_NOTE = `Dưới ${SMALL} người hoặc suy ra được, không hiện`;
