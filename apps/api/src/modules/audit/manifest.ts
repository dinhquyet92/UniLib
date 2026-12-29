import type { Manifest } from '../../manifest.js';

export { AuditModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  auditor: { order: 87, label: 'Xem nhật ký thao tác', perLibrary: false, about: 'Xem và xuất nhật ký thao tác của trường. Không kèm quyền quản trị, và quản trị viên không tự có quyền này.' },
};
