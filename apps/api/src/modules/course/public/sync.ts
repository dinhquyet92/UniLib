/**
 * Áp dữ liệu Quản lý đào tạo vào học phần, lớp, danh sách lớp. Module dùng: `imports: [CourseModule]` rồi tiêm `CourseSync` và
 * gọi `apply()` với Feed đã đọc sẵn (docs/dac-ta/sis.md, mục 4).
 */
export { type Applied, CourseSync, type LineStatus } from '../sync.js';
export {
  each, type EnrolmentFeed, type Feed, type FeedLine, pick, readEnrolments, readSections, type SectionFeed,
} from '../feed.js';
export { CsvError, fold, parseDate, readCsv } from '../csv.js';
