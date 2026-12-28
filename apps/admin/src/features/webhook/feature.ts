import type { Feature } from '../../lib/feature';
import { WEBHOOK_ADMIN } from './types';

const roles = [WEBHOOK_ADMIN];

export default {
  nav: [
    { href: '/webhook', label: 'Webhook', roles, group: 'quan-tri', order: 850 },
  ],
  home: { href: '/webhook', roles, order: 85, work: 'quản lý webhook' },
} satisfies Feature;
