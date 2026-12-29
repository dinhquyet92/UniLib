import type { Feature } from '../../lib/feature';
import { AUDITOR } from './types';

const roles = [AUDITOR];

export default {
  nav: [{ href: '/nhat-ky', label: 'Nhật ký thao tác', roles, group: 'bao-cao', order: 590 }],
  home: { href: '/nhat-ky', roles, order: 88, work: 'xem nhật ký thao tác' },
} satisfies Feature;
