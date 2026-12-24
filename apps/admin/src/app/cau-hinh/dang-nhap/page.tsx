import type { Metadata } from 'next';
import { LoginSettings } from '../../../components/login-settings';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { type LoginView, TENANT_ADMIN } from '../../../lib/tenant-admin';

export const metadata: Metadata = { title: 'Đăng nhập' };

export default async function Login() {
  const { user, token } = await requireRole(TENANT_ADMIN, '/cau-hinh/dang-nhap');
  const view = await callApi<LoginView>(await currentHost(), '/v1/tenant-admin/login', { token });
  return (
    <Shell user={user} at="/cau-hinh/dang-nhap">
      <div className="head"><h1>Đăng nhập</h1></div>
      <p className="muted">
        Cách bạn đọc và thủ thư đăng nhập bằng tài khoản của trường (WSO2). Mật khẩu của hai ứng dụng không nằm ở đây:
        người vận hành đặt trong kho bí mật.
      </p>
      <LoginSettings initial={view} />
    </Shell>
  );
}
