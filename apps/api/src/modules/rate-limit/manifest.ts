import type { Manifest } from '../../manifest.js';

export { RateLimitModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  api_admin: { order: 86, label: 'Quản lý API và giới hạn tốc độ', perLibrary: false, about: 'Đặt giới hạn tốc độ, khai máy gọi API và xem số lượt vượt. Không xem được dữ liệu nghiệp vụ.' },
};
