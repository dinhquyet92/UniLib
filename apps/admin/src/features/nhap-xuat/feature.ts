import type { Feature } from '../../lib/feature';

// Giai đoạn này dùng vai trò biên mục toàn trường; khi có vai trò `preservation` (nhánh fixity) thì đổi `roles`.
const roles = ['cataloger'];

export default {
  nav: [{ href: '/bao-quan/nhap-xuat', label: 'Nhập/xuất hàng loạt', roles, group: 'kho', order: 150 }],
} satisfies Feature;
