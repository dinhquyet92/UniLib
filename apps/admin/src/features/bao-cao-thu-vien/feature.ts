import type { Feature } from '../../lib/feature';
import { ROLE } from './types';

export default {
  nav: [
    { href: '/bao-cao-thu-vien', label: 'Báo cáo thư viện', roles: [ROLE], group: 'bao-cao', order: 530 },
    { href: '/bao-cao-thu-vien/ho-so', label: 'Bảng kê hồ sơ dữ liệu', roles: [ROLE, 'privacy_officer'], group: 'bao-cao', order: 550 },
  ],
  home: { href: '/bao-cao-thu-vien', roles: [ROLE], order: 95, work: 'lập báo cáo thư viện' },
} satisfies Feature;
