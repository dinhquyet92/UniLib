import type { Manifest } from '../../manifest.js';

export { PreservationModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  preservation: {
    order: 95, label: 'Bảo quản tài liệu số', perLibrary: false,
    about: 'Xem báo cáo toàn vẹn tệp, kiểm lại và xử lý tệp hỏng, chỉnh ngân sách kiểm. Không kèm quyền đọc nội dung tài liệu.',
  },
};
