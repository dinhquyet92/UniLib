import type { Feature } from '../../lib/feature';
import { ILL_LIBRARIAN } from './types';

const roles = [ILL_LIBRARIAN];

export default {
  nav: [{ href: '/lien-thu-vien', label: 'Liên thư viện', roles, group: 'bo-sung', order: 440 }],
  home: { href: '/lien-thu-vien', roles, order: 47, work: 'liên thư viện' },
} satisfies Feature;
