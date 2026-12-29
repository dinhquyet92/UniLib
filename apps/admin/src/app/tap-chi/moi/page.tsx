import { FormPage, Notice } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { SubscriptionForm } from '../../../features/tap-chi/subscription-form';
import { type Library, reachable, SERIALS_CLERK, type VendorLite } from '../../../features/tap-chi/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Thêm đăng ký tạp chí' };

export default async function NewSubscriptionPage() {
  const { user, token } = await requireRole(SERIALS_CLERK, '/tap-chi/moi');
  const data = await callApi<{ enabled: boolean; vendors: VendorLite[]; libraries: Library[] }>(await currentHost(), '/v1/serials/vendors-lite', { token });
  return (
    <Shell user={user} at="/tap-chi">
      <FormPage
        title="Thêm đăng ký tạp chí"
        crumbs={[{ label: 'Tạp chí định kỳ', href: '/tap-chi' }, { label: 'Thêm đăng ký' }]}
        lead="Chọn biểu ghi tạp chí có sẵn trong kho tài liệu, rồi khai nhà cung cấp và cách nhận số."
        footer={null}
      >
        {data.enabled
          ? <SubscriptionForm libraries={reachable(user.roles, data.libraries)} vendors={data.vendors} />
          : <Notice tone="warn">Tính năng chưa bật. Quản trị trường bật “Tạp chí định kỳ” ở mục Tính năng.</Notice>}
      </FormPage>
    </Shell>
  );
}
