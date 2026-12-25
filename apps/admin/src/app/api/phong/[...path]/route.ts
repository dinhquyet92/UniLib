import { proxyTo } from '../../../../lib/proxy';

/** Khai phòng và xử lý lượt đặt (docs/dac-ta/phong-ghi-chu.md). */
const handle = proxyTo('/v1/rooms/');
export { handle as POST, handle as PUT };
