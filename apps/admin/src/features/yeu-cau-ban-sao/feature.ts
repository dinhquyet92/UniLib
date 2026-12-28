import type { Feature } from '../../lib/feature';

const roles = ['repository_manager'];

export default {
  nav: [{ href: '/yeu-cau-ban-sao', label: 'Yêu cầu bản sao', roles, group: 'luan-van', order: 320 }],
} satisfies Feature;
