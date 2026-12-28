import { defineArea } from '../index';

/** Trang "Học liệu của tôi". */
export const hocLieu = defineArea(
  {
    title: 'Học liệu của tôi',
    requirement: { textbook: 'Giáo trình', required: 'Bắt buộc', recommended: 'Tham khảo' },
    none: 'Chưa thấy lớp học phần nào bạn đang học trong học kỳ này. Danh sách lớp do phòng đào tạo gửi sang; nếu bạn vừa đăng ký, hãy chờ vài ngày hoặc hỏi phòng đào tạo.',
    scope: 'Theo các lớp đang mở và sắp mở trong hai tuần tới. Thư viện cập nhật khi giảng viên đổi đề cương.',
    teaching: 'Bạn dạy lớp này',
    noList: 'Học phần này chưa có danh mục học liệu.',
    wholeCourse: 'Cả học phần',
    week: (n: number) => `Tuần ${n}`,
    read: (locator: string) => `Đọc: ${locator}`,
    online: 'Đọc online',
    acquiring: 'Thư viện đang bổ sung',
  },
  {
    title: 'My course readings',
    requirement: { textbook: 'Textbook', required: 'Required', recommended: 'Recommended' },
    none: 'No class you are enrolled in this semester was found. Class lists are sent over by the academic affairs office; if you have just registered, wait a few days or ask the office.',
    scope: 'Covers classes now open or opening within the next two weeks. The library updates this when a lecturer changes the syllabus.',
    teaching: 'You teach this class',
    noList: 'This course has no reading list yet.',
    wholeCourse: 'Whole course',
    week: (n: number) => `Week ${n}`,
    read: (locator: string) => `Read: ${locator}`,
    online: 'Read online',
    acquiring: 'Library is acquiring this',
  },
);
