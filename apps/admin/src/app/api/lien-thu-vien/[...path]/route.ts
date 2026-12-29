import { proxyTo } from '../../../../lib/proxy';

/** Liên thư viện. Chỉ ghi: trang đọc dữ liệu ở phía máy chủ. */
const handle = proxyTo('/v1/ill/');
export { handle as POST, handle as PUT };
