import type { Manifest } from '../../manifest.js';

export { AssistantModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  assistant_admin: {
    order: 90, label: 'Quản lý trợ lý AI', perLibrary: false,
    about: 'Đặt hạn mức chi phí của trợ lý AI, xem đã tiêu bao nhiêu và bao nhiêu tài liệu trong chỉ mục. Không xem được ai hỏi gì.',
  },
};
