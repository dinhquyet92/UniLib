import type { Manifest } from '../../manifest.js';

export { EresourceModule as default } from './eresource.module.js';

export const roles: Manifest['roles'] = {
  eresource_manager: { order: 80, label: 'Cơ sở dữ liệu mua', perLibrary: false, about: 'Khai hợp đồng cơ sở dữ liệu, nhập số liệu COUNTER, xem chi phí mỗi lượt dùng.' },
};
