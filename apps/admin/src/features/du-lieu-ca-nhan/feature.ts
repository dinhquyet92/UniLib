import type { Feature } from '../../lib/feature';

const roles = ['privacy_officer'];

export default {
  nav: [{ href: '/du-lieu-ca-nhan', label: 'Yêu cầu dữ liệu cá nhân', roles, group: 'quan-tri', order: 520 }],
} satisfies Feature;
