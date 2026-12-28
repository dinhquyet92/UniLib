import type { Feature } from '../../lib/feature';
import { SPACE_MANAGER } from './types';

const roles = [SPACE_MANAGER];

export default {
  nav: [
    { href: '/phong', label: 'Phòng đã đặt', roles, group: 'luu-thong', order: 480 },
    { href: '/phong/danh-sach', label: 'Khai phòng', roles, group: 'luu-thong', order: 485 },
  ],
  home: { href: '/phong', roles, order: 38, work: 'quản lý phòng' },
} satisfies Feature;
