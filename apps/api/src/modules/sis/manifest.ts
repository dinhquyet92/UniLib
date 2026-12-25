import type { Manifest } from '../../manifest.js';

export { SisModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  sis_admin: {
    order: 80, label: 'Đồng bộ đào tạo', perLibrary: false,
    about: 'Nhập người học từ Quản lý đào tạo, duyệt lần đồng bộ bị chặn, khai hệ thống được hỏi bạn đọc còn nợ không.',
  },
};
