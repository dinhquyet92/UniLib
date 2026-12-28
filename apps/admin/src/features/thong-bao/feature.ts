import type { Feature } from '../../lib/feature';
import { NOTIFICATION_ADMIN } from './types';

const roles = [NOTIFICATION_ADMIN];

export default {
  nav: [
    { href: '/thong-bao', label: 'Thông báo', roles, group: 'quan-tri', order: 600 },
  ],
  home: { href: '/thong-bao', roles, order: 70, work: 'thông báo' },
} satisfies Feature;
