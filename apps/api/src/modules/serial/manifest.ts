import type { Manifest } from '../../manifest.js';

export { SerialModule as default } from './serial.module.js';

export const roles: Manifest['roles'] = {
  serials_clerk: { order: 75, label: 'Tạp chí định kỳ', perLibrary: true, about: 'Khai đăng ký tạp chí, nhận số, đòi số thiếu và đóng tập tại thư viện được cấp.' },
};
