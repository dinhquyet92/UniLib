import { proxyTo } from '../../../../lib/proxy';

/** Mẫu thư và tình trạng gửi thư (docs/dac-ta/notification.md). Chỉ JSON. */
const handle = proxyTo('/v1/notifications/');
export { handle as GET, handle as PUT, handle as DELETE };
