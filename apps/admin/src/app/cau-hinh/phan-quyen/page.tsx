import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { StaffRoles } from '../../../components/staff-roles';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { type RolesView, TENANT_ADMIN } from '../../../lib/tenant-admin';

export const metadata: Metadata = { title: 'Phân quyền' };

export default async function Roles() {
  const { user, token } = await requireRole(TENANT_ADMIN, '/cau-hinh/phan-quyen');
  const view = await callApi<RolesView>(await currentHost(), '/v1/tenant-admin/roles', { token });
  return (
    <Shell user={user} at="/cau-hinh/phan-quyen">
      <div className="head"><h1>Phân quyền</h1></div>
      <p className="muted">
        Mỗi người chỉ làm được việc của vai trò mình có. Quản trị trường không tự có quyền xem bạn đọc hay biểu ghi,
        và không tự cấp vai trò cho chính mình.
      </p>
      <StaffRoles view={view} />
    </Shell>
  );
}
