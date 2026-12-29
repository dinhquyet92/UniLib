import { proxyTo } from '../../../../lib/proxy';

/** Nhập/xuất hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6): việc xuất, nhập, tải metadata. */
const handle = proxyTo('/v1/bulk-transfer/');
export { handle as GET, handle as POST };
