import type { Feature } from '../../lib/feature';
import { CIRCULATION_MANAGER } from './types';

export default {
  nav: [{ href: '/tu-phuc-vu', label: 'Trạm tự mượn', roles: [CIRCULATION_MANAGER], group: 'luu-thong', order: 470 }],
} satisfies Feature;
