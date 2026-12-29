import type { Manifest } from '../../manifest.js';

export { PrivacyModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  privacy_officer: {
    order: 100, label: 'Phụ trách dữ liệu cá nhân', perLibrary: false,
    about: 'Xử lý yêu cầu của bạn đọc về dữ liệu cá nhân, đặt thời hạn lưu giữ, ghi sự cố. Không xem nội dung ghi chú hay lịch sử đọc.',
  },
};
