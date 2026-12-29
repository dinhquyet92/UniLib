import type { Feature } from '../../lib/feature';
import { AUTHORITY_MANAGER } from './types';

export default {
  nav: [
    { href: '/authority', label: 'Tên tác giả, đề mục', roles: ['cataloger', AUTHORITY_MANAGER], group: 'kho', order: 160 },
    { href: '/authority/gop', label: 'Gộp tên trùng', roles: [AUTHORITY_MANAGER], group: 'kho', order: 170 },
  ],
  home: { href: '/authority', roles: [AUTHORITY_MANAGER], order: 15, work: 'quản lý tên tác giả, đề mục' },
} satisfies Feature;
