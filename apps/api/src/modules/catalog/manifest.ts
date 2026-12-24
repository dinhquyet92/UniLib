import type { Manifest } from '../../manifest.js';

export { CatalogModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  cataloger: { order: 10, label: 'Biên mục', perLibrary: true, about: 'Nhập, sửa, công bố biểu ghi và bản in; tải tài liệu số và đặt quyền đọc.' },
};
