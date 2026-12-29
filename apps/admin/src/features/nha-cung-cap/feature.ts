import type { Feature } from '../../lib/feature';
import { ACQUISITIONS } from './types';

export default {
  nav: [
    { href: '/nha-cung-cap', label: 'Nhà cung cấp, hoá đơn', roles: [ACQUISITIONS], group: 'bo-sung', order: 414 },
  ],
} satisfies Feature;
