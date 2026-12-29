import { proxyTo } from '../../../../lib/proxy';

/** Hạn chế công bố (docs/dac-ta/phap-ly-vn.md mục 3.6). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/repository/restrictions/');
export { handle as GET, handle as POST, handle as PUT };
