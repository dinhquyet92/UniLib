import { ListPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Shell } from '../../../components/shell';
import { Settings } from '../../../features/sushi/settings';
import { ANALYST } from '../../../features/thong-ke/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Cấu hình SUSHI' };

/** Khoá cho bên thu thập báo cáo COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 4). */
export default async function SushiPage() {
  const { user, token } = await requireRole(ANALYST, '/thong-ke/sushi');
  return (
    <Shell user={user} at="/thong-ke/sushi">
      <ListPage
        title="Cấu hình SUSHI"
        crumbs={[{ label: 'Quản trị' }, { label: 'Cấu hình SUSHI' }]}
        lead="SUSHI để một hệ thống bên ngoài tự lấy báo cáo lượt dùng COUNTER của kho mỗi tháng. Báo cáo chỉ có số lượt theo tài liệu, không có thông tin người đọc."
      >
        <Suspense fallback={<div className="skel-lines" role="status" aria-busy="true"><span className="ul-vh">Đang tải cấu hình</span><span className="skel" style={{ height: '90px' }} /><span className="skel" style={{ height: '180px' }} /></div>}>
          <Settings token={token} />
        </Suspense>
      </ListPage>
    </Shell>
  );
}
