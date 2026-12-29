import type { Metadata } from 'next';
import { RestrictionsEditor } from '../../../components/restrictions';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, hasRole, requireRole } from '../../../lib/auth';
import { type RestrictionList, type Tab, TABS } from '../../../lib/restrictions';

export const metadata: Metadata = { title: 'Hạn chế công bố' };

export default async function Restrictions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).muc;
  const tab: Tab = typeof raw === 'string' && raw in TABS ? (raw as Tab) : 'pending';
  const path = `/luan-van/han-che${tab === 'pending' ? '' : `?muc=${tab}`}`;
  const { user, token } = await requireRole('repository_restricted', path);
  const view = await callApi<RestrictionList>(await currentHost(), `/v1/repository/restrictions?tab=${tab}`, { token });
  return (
    <Shell user={user} at="/luan-van/han-che">
      <div className="head"><h1>Hạn chế công bố</h1></div>
      <p className="muted lead">
        Tài liệu chưa được công bố hoặc phải ngừng phát. Khi còn hạn chế, không ai mở được quyền đọc, kể cả từ biên mục.
        Quá ngày xét lại, hệ thống chỉ nhắc, không tự mở. Gỡ hạn chế cần hai người.
      </p>
      <RestrictionsEditor key={tab} initial={view} initialTab={tab} manager={hasRole(user, 'repository_manager')} />
    </Shell>
  );
}
