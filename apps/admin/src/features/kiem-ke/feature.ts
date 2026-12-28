import type { Feature } from '../../lib/feature';
import { INVENTORY_CLERK } from './types';

const roles = [INVENTORY_CLERK];

export default {
  nav: [{ href: '/kiem-ke', label: 'Kiểm kê kho', roles, group: 'luu-thong', order: 480 }],
  home: { href: '/kiem-ke', roles, order: 45, work: 'kiểm kê' },
} satisfies Feature;
