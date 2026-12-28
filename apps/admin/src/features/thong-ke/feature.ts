import type { Feature } from '../../lib/feature';
import { ANALYST } from './types';

const roles = [ANALYST];

export default {
  nav: [
    { href: '/thong-ke', label: 'Thống kê', roles, group: 'bao-cao', order: 500 },
    { href: '/thong-ke/kiem-dinh', label: 'Kiểm định', roles, group: 'bao-cao', order: 510 },
  ],
  home: { href: '/thong-ke', roles, order: 80, work: 'xem thống kê' },
} satisfies Feature;
