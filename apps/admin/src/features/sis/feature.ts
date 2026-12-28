import type { Feature } from '../../lib/feature';
import { SIS_ADMIN } from './types';

const roles = [SIS_ADMIN];

export default {
  nav: [
    { href: '/dao-tao', label: 'Đồng bộ đào tạo', roles, group: 'quan-tri', order: 700 },
    { href: '/dao-tao/ket-noi', label: 'Hỏi không nợ', roles, group: 'quan-tri', order: 710 },
  ],
  home: { href: '/dao-tao', roles, order: 80, work: 'đồng bộ đào tạo' },
} satisfies Feature;
