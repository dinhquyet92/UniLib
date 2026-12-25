import { proxyTo } from '../../../../lib/proxy';

/** Đối soát phí và tài khoản nhận tiền (docs/dac-ta/payment.md). */
const handle = proxyTo('/v1/payments/');
export { handle as GET, handle as POST, handle as PUT };
