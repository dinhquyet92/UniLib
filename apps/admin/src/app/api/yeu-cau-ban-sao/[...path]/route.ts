import { proxyTo } from '../../../../lib/proxy';

/** Hộp thư yêu cầu bản sao. Chỉ ghi: trang đọc dữ liệu ở phía máy chủ. */
const handle = proxyTo('/v1/admin/copy-requests/');
export { handle as POST };
