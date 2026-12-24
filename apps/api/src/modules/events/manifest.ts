import type { Manifest } from '../../manifest.js';

export { EventsModule as default } from './events.module.js';

export const roles: Manifest['roles'] = {
  webhook_admin: { order: 85, label: 'Quản lý webhook', perLibrary: false, about: 'Chọn hệ thống ngoài được nhận sự kiện của thư viện, trong đó có mã người mượn.' },
};
