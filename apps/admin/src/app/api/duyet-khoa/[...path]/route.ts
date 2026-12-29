import { proxyTo } from '../../../../lib/proxy';

/** Khoa duyệt luận văn (docs/dac-ta/phap-ly-vn.md, mục 3.6). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/unit-reviews/');
export { handle as GET, handle as POST, handle as PUT };
