/** Sự kiện của module course (docs/15-hoc-lieu-hoc-phan.md). Payload chỉ có mã, không có nhan đề. */
export interface CourseEvents {
  /**
   * subject: courses/<mã nội bộ của học phần>. `instanceIds`: các tài liệu đã công bố trong danh mục lúc phát, dùng làm uuid
   * ở giao diện DSpace.
   */
  'vn.edu.unilib.readinglist.updated.v1': { courseCode: string; instanceIds: string[] };
}
