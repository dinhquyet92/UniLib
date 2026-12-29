import { proxyTo } from '../../../../lib/proxy';

const handle = proxyTo('/v1/serials/');
export { handle as GET, handle as POST, handle as PUT };
