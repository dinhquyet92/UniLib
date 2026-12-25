import type { Manifest } from '../../manifest.js';

export { PaymentModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  cashier: { order: 35, label: 'Thu ngân đối soát', perLibrary: false, about: 'Tải sao kê ngân hàng, ghi khoản bạn đọc chuyển vào sổ phí.' },
};
