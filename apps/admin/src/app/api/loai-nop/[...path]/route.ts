import { proxyTo } from '../../../../lib/proxy';

/** Loại nhận nộp luận văn (docs/13). Chỉ đọc và ghi JSON. */
const handle = proxyTo('/v1/repository/submission-targets/');
export { handle as GET, handle as POST, handle as PUT };
