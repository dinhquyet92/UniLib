import type { Feature } from '../../lib/feature';

const roles = ['repository_manager'];

export default {
  nav: [
    { href: '/luan-van', label: 'Luận văn', roles, order: 300 },
    { href: '/luan-van/loai-nop', label: 'Loại nhận nộp', roles, order: 310 },
  ],
  home: { href: '/luan-van', roles, order: 40, work: 'luận văn' },
} satisfies Feature;
