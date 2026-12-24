import type { Metadata } from 'next';
import { type FeedBatch, ReservesImport } from '../../../components/reserves-import';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireReserves } from '../../../lib/reserves-auth';

export const metadata: Metadata = { title: 'Nhập tệp học phần' };

export default async function Import() {
  const { user, token } = await requireReserves('/hoc-lieu/nhap');
  const recent = await callApi<FeedBatch[]>(await currentHost(), '/v1/course-reserves/imports', { token });
  return (
    <Shell user={user} at="/hoc-lieu/nhap">
      <div className="head"><h1>Nhập tệp học phần</h1></div>
      <p>
        Chưa nối được với phần mềm Quản lý đào tạo, nên dữ liệu học phần nhận qua ba tệp CSV, nhập theo thứ tự dưới đây.
        Khi có kết nối, phần này sẽ tự đồng bộ.
      </p>
      <ReservesImport recent={recent} />
    </Shell>
  );
}
