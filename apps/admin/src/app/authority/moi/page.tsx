import { PageHead } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { requireAuthority } from '../../../features/authority/access';
import { AuthorityEditor } from '../../../features/authority/editor';

export const metadata: Metadata = { title: 'Thêm tên chuẩn' };

export default async function NewAuthority() {
  const { user } = await requireAuthority('/authority/moi');
  return (
    <Shell user={user} at="/authority">
      <div className="ul-page">
        <PageHead title="Thêm tên chuẩn" crumbs={[{ label: 'Tên tác giả, đề mục', href: '/authority' }, { label: 'Thêm' }]} />
        <AuthorityEditor authority={null} editable />
      </div>
    </Shell>
  );
}
