import type { Feature } from '../../lib/feature';
import { ROLE } from '../bao-cao-thu-vien/types';

export default {
  nav: [{ href: '/gui-thu-vien-quoc-gia', label: 'Gửi Thư viện Quốc gia', roles: [ROLE], group: 'bao-cao', order: 540 }],
} satisfies Feature;
