import type { Manifest } from '../../manifest.js';

export { AccountsModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  patron_records: { order: 60, label: 'Quản lý tài khoản bạn đọc', perLibrary: false, about: 'Xử lý tài khoản đăng nhập chưa khớp mã sinh viên, cán bộ.' },
};
