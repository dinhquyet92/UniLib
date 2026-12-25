import type { Manifest } from '../../manifest.js';

export { SpaceModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  space_manager: { order: 55, label: 'Quản lý phòng và chỗ ngồi', perLibrary: true, about: 'Khai phòng, xem ai đặt, ghi nhận nhận phòng, huỷ lượt đặt.' },
};
