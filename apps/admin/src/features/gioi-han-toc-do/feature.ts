import type { Feature } from '../../lib/feature';
import { API_ADMIN } from './types';

const roles = [API_ADMIN];

export default {
  nav: [{ href: '/gioi-han-toc-do', label: 'Giới hạn tốc độ', roles, group: 'quan-tri', order: 870 }],
  home: { href: '/gioi-han-toc-do', roles, order: 87, work: 'quản lý giới hạn tốc độ của API' },
} satisfies Feature;
