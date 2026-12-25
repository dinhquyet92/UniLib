import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { FeatureSwitches, type FeatureView } from '../../../features/tinh-nang/switches';
import { callApi } from '../../../lib/api';
import { currentHost, requireTenantAdmin } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Tính năng' };

/** Cờ tính năng của trường (docs/dac-ta/events.md). */
export default async function FeatureFlags() {
  const { user, token } = await requireTenantAdmin('/cau-hinh/tinh-nang');
  const { features } = await callApi<{ features: FeatureView[] }>(await currentHost(), '/v1/tenant-admin/features', { token });
  return (
    <Shell user={user} at="/cau-hinh/tinh-nang">
      <div className="head"><h1>Tính năng</h1></div>
      <p className="muted lead">Các tính năng trường tự chọn dùng hay không. Bật hoặc tắt có hiệu lực ngay.</p>
      {features.length === 0 ? <p className="empty">Chưa có tính năng nào để chọn.</p> : <FeatureSwitches initial={features} />}
    </Shell>
  );
}
