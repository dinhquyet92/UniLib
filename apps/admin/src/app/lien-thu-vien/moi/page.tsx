import { FormPage, Notice } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { NewRequest } from '../../../features/lien-thu-vien/new-request';
import { ILL_LIBRARIAN, type Listing, type Partner, PATH } from '../../../features/lien-thu-vien/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Yêu cầu liên thư viện mới' };

export default async function NewIllRequest({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const role = (await searchParams).role === 'lender' ? 'lender' : 'borrower';
  const { user, token } = await requireRole(ILL_LIBRARIAN, `${PATH}/moi?role=${role}`);
  const host = await currentHost();
  const [{ enabled, libraries }, { partners }] = await Promise.all([
    callApi<Listing>(host, '/v1/ill/requests', { token }), callApi<{ partners: Partner[] }>(host, '/v1/ill/partners', { token }),
  ]);
  return (
    <Shell user={user} at={PATH}>
      <FormPage title="Yêu cầu liên thư viện mới" crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Liên thư viện', href: PATH }, { label: 'Yêu cầu mới' }]} footer={null}>
        {enabled ? <NewRequest role={role} libraries={libraries} partners={partners} /> : <Notice>Trường chưa bật tính năng này. Quản trị trường bật ở Quản trị, mục Tính năng.</Notice>}
      </FormPage>
    </Shell>
  );
}
