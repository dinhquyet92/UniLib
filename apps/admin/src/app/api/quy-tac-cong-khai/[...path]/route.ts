import { proxyTo } from '../../../../lib/proxy';

/** Quy tắc thời gian công khai toàn văn (docs/dac-ta/phap-ly-vn.md mục 3.6). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/repository/publication-rules/');
export { handle as GET, handle as POST, handle as PUT };
