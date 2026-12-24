import { proxyTo } from '../../../../lib/proxy';

const handle = proxyTo('/v1/cataloging/');
export { handle as DELETE, handle as GET, handle as POST, handle as PUT };
