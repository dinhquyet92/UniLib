import { proxyTo } from '../../../../lib/proxy';

/** Phân quyền và cấu hình đăng nhập của quản trị trường (docs/18, mục 18.4). Chỉ JSON. */
const handle = proxyTo('/v1/tenant-admin/');
export { handle as GET, handle as POST, handle as PUT };
