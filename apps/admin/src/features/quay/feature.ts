import type { Feature } from '../../lib/feature';

const roles = ['circulation_desk', 'circulation_manager'];

export default {
  nav: [
    { href: '/quay', label: 'Mượn sách', roles, group: 'luu-thong', order: 400 },
    { href: '/quay/tra', label: 'Trả sách', roles, group: 'luu-thong', order: 410 },
    { href: '/quay/cho-lay', label: 'Sách chờ lấy', roles, group: 'luu-thong', order: 420 },
    { href: '/quay/dieu-chuyen', label: 'Điều chuyển', roles, group: 'luu-thong', order: 425 },
    { href: '/quay/luat', label: 'Luật mượn', roles, group: 'luu-thong', order: 430 },
    { href: '/quay/lich-nghi', label: 'Lịch nghỉ', roles, group: 'luu-thong', order: 440 },
    { href: '/quay/duyet', label: 'Duyệt ghi đè', roles, group: 'luu-thong', order: 450 },
  ],
  home: { href: '/quay', roles, order: 30, work: 'mượn trả' },
} satisfies Feature;
