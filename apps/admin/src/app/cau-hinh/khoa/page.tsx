import type { Metadata } from 'next';
import { OrgUnitsEditor } from '../../../components/org-units';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireTenantAdmin } from '../../../lib/auth';
import type { OrgUnit } from '../../../lib/settings';

export const metadata: Metadata = { title: 'Danh mục khoa' };

export default async function OrgUnits() {
  const { user, token } = await requireTenantAdmin('/cau-hinh/khoa');
  const units = await callApi<OrgUnit[]>(await currentHost(), '/v1/settings/org-units', { token });
  return (
    <Shell user={user} at="/cau-hinh/khoa">
      <div className="head"><h1>Danh mục khoa</h1></div>
      <p className="muted lead">Khoa, viện để biên mục viên gắn cho luận văn, giáo trình, và để bạn đọc lọc kết quả tìm. Mã khoa nên trùng mã ở phần mềm Quản lý đào tạo.</p>
      <OrgUnitsEditor initial={units} />
    </Shell>
  );
}
