import type { Feature } from '../../lib/feature';
import { TENANT_ADMIN } from '../../lib/tenant-admin';

const roles = [TENANT_ADMIN];

export default {
  nav: [
    { href: '/cau-hinh/nhan-dien', label: 'Nhận diện', roles, group: 'quan-tri', order: 920 },
    { href: '/cau-hinh/khoa', label: 'Danh mục khoa', roles, group: 'quan-tri', order: 930 },
  ],
} satisfies Feature;
