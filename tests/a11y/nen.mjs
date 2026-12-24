// Danh sách nền: lỗi trợ năng đã có sẵn, được tạm chấp nhận. Bài apps/admin/test/tinh-nang/tro-nang.mjs chỉ hỏng khi
// có lỗi KHÔNG nằm ở đây, và in ra các dòng ở đây không còn khớp lỗi nào để xoá đi.
// Mỗi dòng: { trang: 'cổng/tài khoản', rule: 'color-contrast', phanTu: '.muted', lyDo: 'vì sao chưa sửa' }.
//   trang, rule, phanTu lấy đúng như bài thử in ra; '*' là khớp mọi giá trị (ví dụ phần đầu trang chung mọi trang).
//   phanTu đã bỏ tổ tiên, vị trí và mã sinh tự động (xem rutGon trong kiem-tra.mjs), nên đổi bố cục không làm lệch.
// Hiện trống: mọi trang đang quét không có lỗi nào.
export default [];
