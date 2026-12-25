import { proxyTo } from '../../../../lib/proxy';

const handle = proxyTo('/v1/analytics/');
export { handle as GET, handle as PUT };
