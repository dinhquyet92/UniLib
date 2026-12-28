import type { Feature } from '../../lib/feature';
import { ERESOURCE_MANAGER } from './types';

const roles = [ERESOURCE_MANAGER];

export default {
  nav: [
    { href: '/csdl-mua', label: 'CSDL mua', roles, group: 'bo-sung', order: 420 },
  ],
  home: { href: '/csdl-mua', roles, order: 46, work: 'cơ sở dữ liệu mua' },
} satisfies Feature;
