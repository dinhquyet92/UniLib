import type { Feature } from '../../lib/feature';

const roles = ['cataloger'];

export default {
  nav: [
    { href: '/bien-muc', label: 'Biểu ghi', roles, order: 100 },
    { href: '/bien-muc/moi', label: 'Thêm biểu ghi', roles, order: 110 },
    { href: '/bien-muc/nhap-marc', label: 'Nhập tệp MARC', roles, order: 120 },
    { href: '/bien-muc/nhap-bang-tinh', label: 'Nhập bảng tính', roles, order: 130 },
    { href: '/bien-muc/bo-suu-tap', label: 'Bộ sưu tập', roles, order: 140 },
  ],
  home: { href: '/bien-muc', roles, order: 10, work: 'biên mục' },
} satisfies Feature;
