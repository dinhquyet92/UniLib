import type { Manifest } from '../../manifest.js';

export { AcquisitionModule as default } from './acquisition.module.js';

export const roles: Manifest['roles'] = {
  acquisitions: { order: 70, label: 'Bổ sung tài liệu', perLibrary: false, about: 'Đề nghị, duyệt, đặt và nhận sách mua, khai ngân sách các khoa.' },
};
