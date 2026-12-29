import type { Feature } from '../../lib/feature';

export default {
  nav: [
    // unit_reviewer không phải vai trò được cấp: me() thêm vào khi người này là người duyệt của một khoa.
    { href: '/luan-van/duyet-khoa', label: 'Duyệt theo khoa', roles: ['unit_reviewer', 'repository_restricted'], group: 'luan-van', order: 302 },
    { href: '/luan-van/nguoi-duyet-khoa', label: 'Người duyệt theo khoa', roles: ['repository_manager'], group: 'luan-van', order: 312 },
  ],
  home: { href: '/luan-van/duyet-khoa', roles: ['unit_reviewer'], order: 46, work: 'duyệt luận văn của khoa' },
} satisfies Feature;
