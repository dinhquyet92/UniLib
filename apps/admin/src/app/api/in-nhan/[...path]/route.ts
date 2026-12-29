import { proxyTo } from '../../../../lib/proxy';

/** Dữ liệu in nhãn và thẻ (docs/dac-ta/ill-nhan-authority.md, mục 3.2). Chỉ đọc. */
export const GET = proxyTo('/v1/labels/');
