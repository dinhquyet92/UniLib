import type { Metadata } from 'next';
import { BrandEditor } from '../../../components/brand-editor';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireTenantAdmin } from '../../../lib/auth';
import type { BrandView } from '../../../lib/settings';

export const metadata: Metadata = { title: 'Nhận diện' };

export default async function Brand() {
  const { user, token } = await requireTenantAdmin('/cau-hinh/nhan-dien');
  const view = await callApi<BrandView>(await currentHost(), '/v1/settings/brand', { token });
  return (
    <Shell user={user} at="/cau-hinh/nhan-dien">
      <div className="head"><h1>Nhận diện của trường</h1></div>
      <p className="muted lead">Tên, màu và kiểu chữ hiện ở cổng bạn đọc và ứng dụng thủ thư. Sửa ở bản nháp, xem thử, rồi công bố. Bản cũ được giữ để dùng lại.</p>
      <BrandEditor initial={view} />
    </Shell>
  );
}
