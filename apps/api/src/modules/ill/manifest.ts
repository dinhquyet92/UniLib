import type { Manifest } from '../../manifest.js';

export { IllModule as default } from './ill.module.js';

export const roles: Manifest['roles'] = {
  ill_librarian: {
    order: 40, label: 'Liên thư viện', perLibrary: true,
    about: 'Mượn sách của thư viện ngoài cho bạn đọc và cho thư viện ngoài mượn. Thấy bạn đọc nào nhờ mượn gì.',
  },
};
