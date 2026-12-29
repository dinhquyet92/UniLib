import type { Feature } from '../../lib/feature';
import { ANALYST } from '../thong-ke/types';

export default {
  nav: [{ href: '/thong-ke/sushi', label: 'Cấu hình SUSHI', roles: [ANALYST], group: 'quan-tri', order: 870 }],
} satisfies Feature;
