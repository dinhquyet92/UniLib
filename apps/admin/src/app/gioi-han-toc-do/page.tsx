import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { RateLimit } from '../../features/gioi-han-toc-do/rate-limit';
import { API_ADMIN, type RateLimitView } from '../../features/gioi-han-toc-do/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Giới hạn tốc độ' };

export default async function RateLimitPage() {
  const { user, token } = await requireRole(API_ADMIN, '/gioi-han-toc-do');
  const view = await callApi<RateLimitView>(await currentHost(), '/v1/rate-limit', { token });
  return (
    <Shell user={user} at="/gioi-han-toc-do">
      <div className="head"><h1>Giới hạn tốc độ</h1></div>
      <p className="muted lead">
        Giới hạn số lần một địa chỉ, một người hay một máy được gọi API mỗi giây, để một bên gọi dồn dập không làm chậm cả trường.
        Màn hình này không cho xem dữ liệu của bạn đọc.
      </p>
      <RateLimit view={view} />
    </Shell>
  );
}
