import type { Feature } from '../../lib/feature';

export default {
  nav: [
    { href: '/luan-van/han-che', label: 'Hạn chế công bố', roles: ['repository_restricted'], group: 'luan-van', order: 304 },
    { href: '/luan-van/cong-khai', label: 'Công khai toàn văn', roles: ['repository_manager'], group: 'luan-van', order: 306 },
  ],
  home: { href: '/luan-van/han-che', roles: ['repository_restricted'], order: 45, work: 'tài liệu hạn chế' },
} satisfies Feature;
