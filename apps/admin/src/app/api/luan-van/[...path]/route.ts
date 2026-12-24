import { proxyTo } from '../../../../lib/proxy';

/** Duyệt luận văn (docs/13). Chỉ đọc và ghi JSON, không có tệp. */
const handle = proxyTo('/v1/repository/submissions/');
export { handle as GET, handle as POST, handle as PUT };
