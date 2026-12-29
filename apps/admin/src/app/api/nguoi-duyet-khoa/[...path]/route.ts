import { proxyTo } from '../../../../lib/proxy';

/** Khai người duyệt của từng khoa (docs/dac-ta/phap-ly-vn.md, mục 3.6). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/repository/unit-reviewers/');
export { handle as GET, handle as POST, handle as PUT };
