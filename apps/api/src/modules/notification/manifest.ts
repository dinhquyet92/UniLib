import type { Manifest } from '../../manifest.js';

export { NotificationModule as default } from './notification.module.js';

export const roles: Manifest['roles'] = {
  notification_admin: { order: 60, label: 'Quản lý thông báo', perLibrary: false, about: 'Sửa mẫu thư gửi bạn đọc, xem thư có gửi được không. Không thấy ai nhận thư nào.' },
};
