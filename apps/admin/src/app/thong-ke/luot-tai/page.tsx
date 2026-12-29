import { FilterBar, ReportPage, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Shell } from '../../../components/shell';
import { Report } from '../../../features/luot-tai/report';
import { GROUPS } from '../../../features/luot-tai/types';
import { ANALYST, PERIODS } from '../../../features/thong-ke/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Thống kê lượt tải' };

/** Lượt xem, đọc, tải theo quy tắc đếm của COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 4). */
export default async function DownloadsPage({ searchParams }: { searchParams: Promise<{ months?: string; nhom?: string }> }) {
  const asked = await searchParams;
  const months = PERIODS.includes(Number(asked.months)) ? Number(asked.months) : 12;
  const [slug, group] = GROUPS.find(([id]) => id === asked.nhom) ?? GROUPS[0]!;
  const href = (period: number, by: string) => `/thong-ke/luot-tai?months=${period}&nhom=${by}`;
  const { user, token } = await requireRole(ANALYST, href(months, slug));
  return (
    <Shell user={user} at="/thong-ke/luot-tai">
      <ReportPage
        title="Thống kê lượt tải"
        crumbs={[{ label: 'Báo cáo' }, { label: 'Thống kê lượt tải' }]}
        filters={(
          <FilterBar>
            <Tabs label="Kỳ xem" items={PERIODS.map((p) => ({ label: `${p} tháng`, href: href(p, slug), current: p === months }))} />
            <Tabs label="Nhóm số liệu" items={GROUPS.map(([id, , label]) => ({ label, href: href(months, id), current: id === slug }))} />
          </FilterBar>
        )}
      >
        <Suspense key={`${months} ${slug}`} fallback={<Loading />}>
          <Report months={months} group={group} token={token} retry={href(months, slug)} />
        </Suspense>
      </ReportPage>
    </Shell>
  );
}

const Loading = () => (
  <div className="skel-lines" role="status" aria-busy="true">
    <span className="ul-vh">Đang tải số liệu</span>
    {['90px', '32px', '240px'].map((height) => <span key={height} className="skel" style={{ height }} />)}
  </div>
);
