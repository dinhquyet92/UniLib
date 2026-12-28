import type { Feature } from '../../lib/feature';
import { TENANT_ADMIN } from '../../lib/tenant-admin';

const roles = [TENANT_ADMIN];

export default {
  nav: [
    { href: '/cau-hinh/phan-quyen', label: 'Phân quyền', roles, group: 'quan-tri', order: 900 },
    { href: '/cau-hinh/dang-nhap', label: 'Đăng nhập', roles, group: 'quan-tri', order: 910 },
  ],
  home: { href: '/cau-hinh/phan-quyen', roles, order: 90, work: 'quản trị trường' },
} satisfies Feature;
