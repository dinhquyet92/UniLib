import type { Feature } from '../../lib/feature';

const roles = ['cataloger', 'circulation_desk', 'circulation_manager'];

export default {
  nav: [{ href: '/in-nhan', label: 'In nhãn và thẻ', roles, group: 'kho', order: 190 }],
} satisfies Feature;
