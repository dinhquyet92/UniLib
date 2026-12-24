import type { Feature } from '../../lib/feature';
import { TENANT_ADMIN } from '../../lib/tenant-admin';

const roles = [TENANT_ADMIN];

export default {
  nav: [
    { href: '/cau-hinh/nhan-dien', label: 'Nhận diện', roles, order: 920 },
    { href: '/cau-hinh/khoa', label: 'Danh mục khoa', roles, order: 930 },
  ],
} satisfies Feature;
