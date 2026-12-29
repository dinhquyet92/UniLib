import { FormPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { CounterForm } from '../../../features/du-lieu-ca-nhan/counter-form';
import { ROLE } from '../../../features/du-lieu-ca-nhan/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Ghi yêu cầu tại quầy' };

export default async function CounterRequest() {
  const { user } = await requireRole(ROLE, '/du-lieu-ca-nhan/ghi');
  return (
    <Shell user={user} at="/du-lieu-ca-nhan">
      <FormPage
        title="Ghi yêu cầu tại quầy"
        crumbs={[{ label: 'Quản trị' }, { label: 'Yêu cầu dữ liệu cá nhân', href: '/du-lieu-ca-nhan' }, { label: 'Ghi yêu cầu tại quầy' }]}
        lead="Dành cho người đến quầy, hoặc đã rời trường nên không đăng nhập được."
        footer={null}
      >
        <CounterForm />
      </FormPage>
    </Shell>
  );
}
