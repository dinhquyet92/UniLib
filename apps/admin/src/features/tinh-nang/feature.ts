import type { Feature } from '../../lib/feature';
import { TENANT_ADMIN } from '../../lib/tenant-admin';

export default {
  nav: [
    { href: '/cau-hinh/tinh-nang', label: 'Tính năng', roles: [TENANT_ADMIN], group: 'quan-tri', order: 940 },
  ],
} satisfies Feature;
