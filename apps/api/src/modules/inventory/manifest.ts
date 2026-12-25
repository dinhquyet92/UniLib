import type { Manifest } from '../../manifest.js';

export { InventoryModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  inventory_clerk: { order: 45, label: 'Kiểm kê kho', perLibrary: true, about: 'Mở đợt kiểm kê, quét sách trên kệ, chốt và xem chênh lệch.' },
};
