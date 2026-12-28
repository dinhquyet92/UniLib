import type { Feature } from '../../lib/feature';
import { CASHIER } from './types';

const roles = [CASHIER];

export default {
  nav: [
    { href: '/thu-phi', label: 'Đối soát phí', roles, group: 'luu-thong', order: 460 },
    { href: '/thu-phi/tai-khoan', label: 'Tài khoản nhận tiền', roles: ['tenant_admin'], group: 'quan-tri', order: 870 },
  ],
  home: { href: '/thu-phi', roles, order: 35, work: 'đối soát phí' },
} satisfies Feature;
