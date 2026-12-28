import type { Feature } from '../../lib/feature';

const roles = ['cataloger'];

export default {
  nav: [
    { href: '/bien-muc', label: 'Biểu ghi', roles, group: 'kho', order: 100 },
    { href: '/bien-muc/moi', label: 'Thêm biểu ghi', roles, group: 'kho', order: 110 },
    { href: '/bien-muc/nhap-marc', label: 'Nhập tệp MARC', roles, group: 'kho', order: 120 },
    { href: '/bien-muc/nhap-bang-tinh', label: 'Nhập bảng tính', roles, group: 'kho', order: 130 },
    { href: '/bien-muc/bo-suu-tap', label: 'Bộ sưu tập', roles, group: 'kho', order: 140 },
  ],
  home: { href: '/bien-muc', roles, order: 10, work: 'biên mục' },
} satisfies Feature;
