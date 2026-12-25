import type { Feature } from '../../lib/feature';

const roles = ['circulation_desk', 'circulation_manager'];

export default {
  nav: [
    { href: '/quay', label: 'Mượn sách', roles, order: 400 },
    { href: '/quay/tra', label: 'Trả sách', roles, order: 410 },
    { href: '/quay/cho-lay', label: 'Sách chờ lấy', roles, order: 420 },
    { href: '/quay/dieu-chuyen', label: 'Điều chuyển', roles, order: 425 },
    { href: '/quay/luat', label: 'Luật mượn', roles, order: 430 },
    { href: '/quay/lich-nghi', label: 'Lịch nghỉ', roles, order: 440 },
    { href: '/quay/duyet', label: 'Duyệt ghi đè', roles, order: 450 },
  ],
  home: { href: '/quay', roles, order: 30, work: 'mượn trả' },
} satisfies Feature;
