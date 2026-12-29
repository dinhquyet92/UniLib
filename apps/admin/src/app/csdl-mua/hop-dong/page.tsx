import { ListPage, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Access } from '../../../features/hop-dong-csdl/access';
import { Kbart } from '../../../features/hop-dong-csdl/kbart';
import { Licences } from '../../../features/hop-dong-csdl/licences';
import type { AccessData, KbartData, LicenceData } from '../../../features/hop-dong-csdl/types';
import { ERESOURCE_MANAGER } from '../../../features/csdl-mua/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Hợp đồng CSDL' };

const TABS = [['', 'Licence'], ['kbart', 'KBART'], ['truy-cap', 'Truy cập ngoài']] as const;

/** Hợp đồng cơ sở dữ liệu, KBART, truy cập ngoài qua proxy (docs/dac-ta/ill-nhan-authority.md, mục 3.4). */
export default async function ContractsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const tab = (await searchParams).tab;
  const current = tab === 'kbart' || tab === 'truy-cap' ? tab : '';
  const { user, token } = await requireRole(ERESOURCE_MANAGER, `/csdl-mua/hop-dong${current ? `?tab=${current}` : ''}`);
  const host = await currentHost();
  const body = current === 'kbart'
    ? <Kbart data={await callApi<KbartData>(host, '/v1/erm/kbart', { token })} />
    : current === 'truy-cap'
      ? <Access data={await callApi<AccessData>(host, '/v1/erm/access', { token })} />
      : <Licences data={await callApi<LicenceData>(host, '/v1/erm/licences', { token })} />;
  return (
    <Shell user={user} at="/csdl-mua/hop-dong">
      <ListPage
        title="Hợp đồng CSDL"
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Hợp đồng CSDL' }]}
        lead="Hợp đồng với nhà cung cấp, danh mục nhan đề KBART và cách bạn đọc mở cơ sở dữ liệu từ ngoài khuôn viên."
        tabs={<Tabs label="Phần" items={TABS.map(([value, label]) => ({ label, href: `/csdl-mua/hop-dong${value ? `?tab=${value}` : ''}`, current: value === current }))} />}
      >
        {body}
      </ListPage>
    </Shell>
  );
}
