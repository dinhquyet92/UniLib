import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Resources } from '../../features/csdl-mua/resources';
import { ERESOURCE_MANAGER, type Resources as Data } from '../../features/csdl-mua/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Cơ sở dữ liệu mua' };

/** Hợp đồng và số liệu các cơ sở dữ liệu mua (docs/dac-ta/eresource.md). */
export default async function ResourcesPage() {
  const { user, token } = await requireRole(ERESOURCE_MANAGER, '/csdl-mua');
  const data = await callApi<Data>(await currentHost(), '/v1/eresources', { token });
  return (
    <Shell user={user} at="/csdl-mua">
      <div className="head"><h1>Cơ sở dữ liệu mua</h1></div>
      {!data.enabled && <p className="notice">Đang tắt nên chưa ghi được gì. Quản trị trường bật ở mục Tính năng.</p>}
      <Resources data={data} />
    </Shell>
  );
}
