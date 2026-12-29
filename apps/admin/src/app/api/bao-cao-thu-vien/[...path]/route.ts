import { proxyTo } from '../../../../lib/proxy';

/** Báo cáo thư viện, gói gửi Thư viện Quốc gia, nộp luận án. GET chỉ dùng để tải tệp: trang đọc dữ liệu ở phía máy chủ. */
const handle = proxyTo('/v1/compliance/');
export { handle as GET, handle as POST, handle as PUT };
