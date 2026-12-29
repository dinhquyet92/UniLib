import type { Feature } from '../../lib/feature';
import { SERIALS_CLERK } from './types';

const roles = [SERIALS_CLERK];

export default {
  nav: [
    { href: '/tap-chi', label: 'Tạp chí định kỳ', roles, group: 'bo-sung', order: 413 },
  ],
  home: { href: '/tap-chi', roles, order: 47, work: 'tạp chí định kỳ' },
} satisfies Feature;
