import type { Feature } from '../../lib/feature';
import { ROLE } from '../../lib/account-issues';

const roles = [ROLE];

export default {
  nav: [
    { href: '/tai-khoan-chua-khop', label: 'Tài khoản chưa khớp', roles, group: 'quan-tri', order: 500 },
  ],
  home: { href: '/tai-khoan-chua-khop', roles, order: 50, work: 'quản lý tài khoản bạn đọc' },
} satisfies Feature;
