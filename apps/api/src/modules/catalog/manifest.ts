import type { Manifest } from '../../manifest.js';

export { CatalogModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  cataloger: { order: 10, label: 'Biên mục', perLibrary: true, about: 'Nhập, sửa, công bố biểu ghi và bản in; tải tài liệu số và đặt quyền đọc.' },
  authority_manager: { order: 15, label: 'Quản lý tên tác giả, đề mục', perLibrary: false, about: 'Gộp tên tác giả, đề mục bị trùng và hoàn tác; sửa, xoá tên chuẩn dùng chung cả trường.' },
};
