import type { Feature } from '../../lib/feature';

const roles = ['course_reserves'];

export default {
  nav: [
    { href: '/hoc-lieu', label: 'Học liệu', roles, group: 'luan-van', order: 200 },
    { href: '/hoc-lieu/nhap', label: 'Nhập tệp học phần', roles, group: 'luan-van', order: 210 },
  ],
  home: { href: '/hoc-lieu', roles, order: 20, work: 'học liệu' },
} satisfies Feature;
