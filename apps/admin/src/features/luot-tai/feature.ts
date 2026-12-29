import type { Feature } from '../../lib/feature';
import { ANALYST } from '../thong-ke/types';

export default {
  nav: [{ href: '/thong-ke/luot-tai', label: 'Thống kê lượt tải', roles: [ANALYST], group: 'bao-cao', order: 520 }],
} satisfies Feature;
