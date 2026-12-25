import type { Manifest } from '../../manifest.js';

export { AnalyticsModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  analyst: { order: 90, label: 'Thống kê và kiểm định', perLibrary: false, about: 'Xem số liệu sử dụng, báo cáo kiểm định, xuất COUNTER và đặt ngưỡng kiểm định.' },
};
