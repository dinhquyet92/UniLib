import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Clients } from '../../features/ket-noi-may/clients';
import { API_ADMIN, type Client, type Scope } from '../../features/ket-noi-may/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Kết nối máy' };

export default async function ClientsPage() {
  const { user, token } = await requireRole(API_ADMIN, '/ket-noi-may');
  const host = await currentHost();
  const [clients, scopes] = await Promise.all([
    callApi<Client[]>(host, '/v1/api-clients', { token }),
    callApi<Scope[]>(host, '/v1/api-clients/scopes', { token }),
  ]);
  return (
    <Shell user={user} at="/ket-noi-may">
      <div className="head"><h1>Kết nối máy</h1></div>
      <p className="muted lead">
        Hệ thống khác của trường (LMS, quản lý đào tạo, cổng thông tin) gọi API của thư viện bằng một “máy” khai ở đây. UniLib chỉ lưu client id và quyền
        được cấp; bí mật của máy do WSO2 giữ và không bao giờ hiện ra. Trạm tự mượn khai ở màn hình Trạm tự mượn.
      </p>
      <Clients clients={clients} scopes={scopes} />
    </Shell>
  );
}
