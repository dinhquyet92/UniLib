import type { Manifest } from '../../manifest.js';

export { CirculationDeskModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  circulation_desk: { order: 20, label: 'Quầy mượn trả', perLibrary: true, about: 'Cho mượn, nhận trả, gia hạn, thu phí ở quầy.' },
  circulation_manager: { order: 30, label: 'Quản lý mượn trả', perLibrary: false, about: 'Như quầy mượn trả ở mọi cơ sở, thêm sửa luật mượn và miễn giảm phí.' },
};
