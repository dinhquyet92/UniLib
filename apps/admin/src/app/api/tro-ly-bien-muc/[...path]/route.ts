import { proxyTo } from '../../../../lib/proxy';

/** Gợi ý biên mục bằng AI (docs/dac-ta/assistant-ung-dung.md). Việc ghi đi qua cầu bien-muc. */
const handle = proxyTo('/v1/assistant/cataloging/');
export { handle as POST };
