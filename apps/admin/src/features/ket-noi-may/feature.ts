import type { Feature } from '../../lib/feature';
import { API_ADMIN } from './types';

const roles = [API_ADMIN];

export default {
  nav: [{ href: '/ket-noi-may', label: 'Kết nối máy', roles, group: 'quan-tri', order: 860 }],
} satisfies Feature;
