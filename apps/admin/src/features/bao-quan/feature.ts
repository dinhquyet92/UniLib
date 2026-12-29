import type { Feature } from '../../lib/feature';

const roles = ['preservation'];

export default {
  nav: [{ href: '/bao-quan', label: 'Báo cáo toàn vẹn tệp', roles, group: 'bao-cao', order: 530 }],
  home: { href: '/bao-quan', roles, order: 90, work: 'bảo quản tài liệu số' },
} satisfies Feature;
