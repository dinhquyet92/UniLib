import type { Manifest } from '../../manifest.js';

export { TenantAdminModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  tenant_admin: { order: 900, label: 'Quản trị trường', perLibrary: false, about: 'Nhận diện, danh mục khoa, đăng nhập, phân quyền. Không kèm quyền xem bạn đọc hay biểu ghi.' },
};
