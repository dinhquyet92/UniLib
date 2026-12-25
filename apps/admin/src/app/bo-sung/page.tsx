import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Acquisitions } from '../../features/bo-sung/acquisitions';
import { ACQUISITIONS, type Overview } from '../../features/bo-sung/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Bổ sung tài liệu' };

/** Mua bổ sung (docs/dac-ta/acquisition.md). */
export default async function AcquisitionsPage() {
  const { user, token } = await requireRole(ACQUISITIONS, '/bo-sung');
  const data = await callApi<Overview>(await currentHost(), '/v1/acquisitions', { token });
  return (
    <Shell user={user} at="/bo-sung">
      <div className="head"><h1>Bổ sung tài liệu</h1></div>
      {!data.enabled && <p className="notice">Đang tắt nên chưa ghi được gì. Quản trị trường bật ở mục Tính năng.</p>}
      <Acquisitions data={data} />
    </Shell>
  );
}
