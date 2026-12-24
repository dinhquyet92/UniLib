import { proxyTo } from '../../../../lib/proxy';

/** Tài khoản chưa khớp mã (docs/18, mục 18.3). Chỉ JSON. */
const handle = proxyTo('/v1/account-issues/');
export { handle as GET, handle as POST };
