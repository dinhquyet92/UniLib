import type { Manifest } from '../../manifest.js';

export { RepositoryModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  repository_manager: { order: 40, label: 'Thủ thư kho số', perLibrary: false, about: 'Duyệt và công bố luận văn, khoá luận nộp lên.' },
  repository_restricted: { order: 41, label: 'Tài liệu hạn chế', perLibrary: false, about: 'Xem, đặt và gỡ hạn chế công bố; đọc thử tài liệu hạn chế. Gỡ hạn chế cần hai người.' },
};
