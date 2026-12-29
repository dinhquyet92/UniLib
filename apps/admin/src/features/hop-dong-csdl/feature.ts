import type { Feature } from '../../lib/feature';
import { ERESOURCE_MANAGER } from '../csdl-mua/types';

export default {
  nav: [
    { href: '/csdl-mua/hop-dong', label: 'Hợp đồng CSDL', roles: [ERESOURCE_MANAGER], group: 'bo-sung', order: 410 },
  ],
} satisfies Feature;
