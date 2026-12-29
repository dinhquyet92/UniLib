import { ListPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import '../../../features/lien-thu-vien/lien-thu-vien.css';
import { Partners } from '../../../features/lien-thu-vien/partners';
import { ILL_LIBRARIAN, type Partner, PATH } from '../../../features/lien-thu-vien/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Đối tác liên thư viện' };

export default async function IllPartners() {
  const { user, token } = await requireRole(ILL_LIBRARIAN, `${PATH}/doi-tac`);
  const { partners } = await callApi<{ partners: Partner[] }>(await currentHost(), '/v1/ill/partners', { token });
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Đối tác liên thư viện"
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Liên thư viện', href: PATH }, { label: 'Đối tác' }]}
        lead="Thư viện ngoài mà trường mượn sách hoặc cho mượn. Dùng chung cho mọi cơ sở."
      >
        <Partners partners={partners} />
      </ListPage>
    </Shell>
  );
}
