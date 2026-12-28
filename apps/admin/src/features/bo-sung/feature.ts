import type { Feature } from '../../lib/feature';
import { ACQUISITIONS } from './types';

const roles = [ACQUISITIONS];

export default {
  nav: [
    { href: '/bo-sung', label: 'Bổ sung', roles, group: 'bo-sung', order: 410 },
  ],
  home: { href: '/bo-sung', roles, order: 45, work: 'bổ sung tài liệu' },
} satisfies Feature;
