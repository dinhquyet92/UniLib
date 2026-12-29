import { proxyTo } from '../../../../lib/proxy';

/** Sửa metadata hàng loạt: trình duyệt hỏi tiến độ (GET) và gửi các bước (POST). Chỉ biên mục viên toàn trường dùng được. */
const handle = proxyTo('/v1/preservation/bulk-edits/');
export { handle as GET, handle as POST };
