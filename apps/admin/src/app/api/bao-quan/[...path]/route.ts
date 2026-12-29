import { proxyTo } from '../../../../lib/proxy';

/** Báo cáo toàn vẹn tệp: đọc danh sách, tải CSV, kiểm lại, ghi cách xử lý, cài đặt. */
const handle = proxyTo('/v1/preservation/');
export { handle as GET, handle as POST, handle as PUT };
