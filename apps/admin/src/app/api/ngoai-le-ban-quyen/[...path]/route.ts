import { proxyTo } from '../../../../lib/proxy';

/** Căn cứ ngoại lệ bản quyền (docs/dac-ta/phap-ly-vn.md, mục 3.10). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/access/exceptions/');
export { handle as GET, handle as POST, handle as PUT };
