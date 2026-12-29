import { ListPage, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Funds, Years } from '../../../features/nha-cung-cap/funds';
import { open } from '../../../features/nha-cung-cap/load';
import { Sections } from '../../../features/nha-cung-cap/sections';
import { type FundsView, type Year, YEAR_STATUS } from '../../../features/nha-cung-cap/types';

export const metadata: Metadata = { title: 'Quỹ và năm tài chính' };

export default async function FundsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, get } = await open('/nha-cung-cap/quy');
  const { nam } = await searchParams;
  const [{ enabled, years }, view] = await Promise.all([
    get<{ enabled: boolean; years: Year[] }>('fiscal-years'),
    get<FundsView>(`funds${typeof nam === 'string' && /^\d{4}$/.test(nam) ? `?year=${nam}` : ''}`),
  ]);
  const year = years.find((each) => each.year === view.year);
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage
        title="Quỹ và năm tài chính"
        crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: 'Quỹ và năm tài chính' }]}
        tabs={<Sections at="/nha-cung-cap/quy" enabled={enabled} />}
        filters={years.length > 0 && (
          <Tabs label="Năm tài chính" items={years.map((each) => ({ label: `${each.year} (${YEAR_STATUS[each.status].toLowerCase()})`, href: `/nha-cung-cap/quy?nam=${each.year}`, current: each.year === view.year }))} />
        )}
      >
        <Years years={years} year={year} />
        {year && <Funds key={`quy-${year.year}`} view={view} year={year} />}
      </ListPage>
    </Shell>
  );
}
