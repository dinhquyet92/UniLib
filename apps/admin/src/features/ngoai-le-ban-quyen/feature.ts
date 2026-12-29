import type { Feature } from '../../lib/feature';

export default {
  nav: [{ href: '/ngoai-le-ban-quyen', label: 'Ngoại lệ bản quyền', roles: ['copyright_officer', 'repository_manager', 'cataloger'], group: 'kho', order: 180 }],
  home: { href: '/ngoai-le-ban-quyen', roles: ['copyright_officer'], order: 48, work: 'ngoại lệ bản quyền' },
} satisfies Feature;
