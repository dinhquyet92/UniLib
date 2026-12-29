import type { Manifest } from '../../manifest.js';

export { AccessModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  copyright_officer: { order: 42, label: 'Phụ trách bản quyền', perLibrary: false, about: 'Ghi loại ngoại lệ bản quyền pháp chế đã duyệt, duyệt và thu hồi căn cứ của từng tài liệu.' },
};
