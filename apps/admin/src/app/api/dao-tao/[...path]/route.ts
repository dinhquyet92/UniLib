import { proxyTo } from '../../../../lib/proxy';

/** Đồng bộ Quản lý đào tạo (docs/dac-ta/sis.md, mục 7). */
const handle = proxyTo('/v1/sis/');
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
