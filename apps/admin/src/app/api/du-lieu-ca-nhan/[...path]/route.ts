import { proxyTo } from '../../../../lib/proxy';

/** Yêu cầu dữ liệu cá nhân và gỡ dấu đã xoá. Chỉ ghi: trang đọc dữ liệu ở phía máy chủ. */
const handle = proxyTo('/v1/privacy/');
export { handle as POST };
