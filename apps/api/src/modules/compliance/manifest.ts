import type { Manifest } from '../../manifest.js';

export { ComplianceModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  compliance_reporter: {
    order: 95, label: 'Báo cáo và gửi dữ liệu', perLibrary: false,
    about: 'Lập báo cáo theo thông tư, nhập cơ sở vật chất, dựng gói gửi Thư viện Quốc gia, ghi nhận nộp luận án. Không xem dữ liệu của từng người.',
  },
};
