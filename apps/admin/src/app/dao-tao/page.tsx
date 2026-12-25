import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { PeopleImport } from '../../features/sis/people-import';
import { Runs } from '../../features/sis/runs';
import { type Run, SIS_ADMIN } from '../../features/sis/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Đồng bộ đào tạo' };

export default async function SisPage() {
  const { user, token } = await requireRole(SIS_ADMIN, '/dao-tao');
  const { runs } = await callApi<{ runs: Run[] }>(await currentHost(), '/v1/sis/runs', { token });
  return (
    <Shell user={user} at="/dao-tao">
      <div className="head"><h1>Đồng bộ đào tạo</h1></div>
      <p className="muted lead">
        Nhận người học, cán bộ từ phần mềm Quản lý đào tạo. Tệp phòng đào tạo đẩy vào thư mục đã hẹn được nhập tự động; tại đây xem
        kết quả, duyệt lần bị chặn, hoặc tự nhập một tệp.
      </p>
      <Runs runs={runs} />
      <PeopleImport />
    </Shell>
  );
}
