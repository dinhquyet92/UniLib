import { DescriptionList, DetailPage, EmptyState, Notice, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import { BindingsPanel } from '../../../features/tap-chi/bindings-panel';
import { CancelButton } from '../../../features/tap-chi/cancel-button';
import { ClaimsPanel } from '../../../features/tap-chi/claims-panel';
import { PatternPanel } from '../../../features/tap-chi/pattern-panel';
import { ReceivePanel } from '../../../features/tap-chi/receive-panel';
import { SubscriptionForm } from '../../../features/tap-chi/subscription-form';
import {
  type Binding, type Detail, type Issue, type Library, libraryName, LOAN_TYPES, MEDIUM, reachable, SERIALS_CLERK, showDate, SUBSCRIPTION_STATUS, type VendorLite,
} from '../../../features/tap-chi/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Chi tiết đăng ký tạp chí' };

type Search = Record<string, string | string[] | undefined>;
const TABS = [['chu-ky', 'Chu kỳ và dự báo'], ['nhan-so', 'Nhận số'], ['thieu-dong', 'Số thiếu và đóng tập']] as const;

/** Chi tiết một đăng ký, ba thẻ (docs/dac-ta/serials-bo-sung.md, mục 4.1). */
export default async function SubscriptionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const { id } = await params;
  const query = await searchParams;
  const tab = TABS.find(([value]) => value === query.the)?.[0] ?? 'chu-ky';
  const showAll = query.hien === 'tat-ca';
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireRole(SERIALS_CLERK, `/tap-chi/${id}`);
  const host = await currentHost();
  const get = <T,>(path: string) => callApi<T>(host, `/v1/serials/${path}`, { token });
  let detail: Detail;
  try {
    detail = await get<Detail>(`subscriptions/${id}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) notFound();
    throw error;
  }
  if (!detail.enabled) {
    return (
      <Shell user={user} at="/tap-chi">
        <Notice tone="warn">Tính năng chưa bật. Quản trị trường bật “Tạp chí định kỳ” ở mục Tính năng.</Notice>
      </Shell>
    );
  }
  const { subscription, pattern, counts } = detail;
  const lite = await get<{ vendors: VendorLite[]; libraries: Library[] }>('vendors-lite');
  const active = subscription.status === 'active';
  const issues = tab === 'nhan-so'
    ? (await get<{ issues: Issue[] }>(`subscriptions/${id}/issues${showAll ? '' : '?status=expected,late'}`)).issues
    : tab === 'thieu-dong' ? (await get<{ issues: Issue[] }>(`subscriptions/${id}/issues?status=late,claimed,missing,arrived`)).issues : [];
  const bindings = tab === 'thieu-dong' ? (await get<{ bindings: Binding[] }>(`subscriptions/${id}/bindings`)).bindings : [];
  const href = (value: string) => `/tap-chi/${id}?the=${value}`;
  const trouble = (counts.late ?? 0) + (counts.claimed ?? 0);

  return (
    <Shell user={user} at="/tap-chi">
      <DetailPage
        title={subscription.title}
        crumbs={[{ label: 'Tạp chí định kỳ', href: '/tap-chi' }, { label: subscription.title }]}
        status={`${SUBSCRIPTION_STATUS[subscription.status]}${subscription.issn ? ` · ISSN ${subscription.issn}` : ''}`}
        tabs={<Tabs label="Các thẻ của đăng ký" items={TABS.map(([value, label]) => ({
          label, href: href(value), current: value === tab,
          count: value === 'nhan-so' ? (counts.expected ?? 0) + (counts.late ?? 0) : value === 'thieu-dong' ? trouble : undefined,
        }))} />}
        aside={(
          <>
            <DescriptionList items={[
              ['Nhà cung cấp', subscription.vendorName ?? 'Chưa chọn'],
              ['Loại', MEDIUM[subscription.medium]],
              ['Cơ sở nhận số', libraryName(lite.libraries, subscription.libraryId)],
              ['Thời hạn', `${showDate(subscription.startsOn)}${subscription.endsOn ? ` đến ${showDate(subscription.endsOn)}` : ' đến khi huỷ'}`],
              ['Loại mượn của số mới', LOAN_TYPES[subscription.loanType]],
              ['Chờ trước khi tính chậm', `${subscription.graceDays} ngày`],
              ['Đòi tối đa', `${subscription.maxClaims} lần`],
              ...(subscription.url ? [['Bản điện tử', subscription.url] as const] : []),
            ]} />
            {(subscription.status === 'active' || subscription.status === 'paused') && (
              <>
                <details className="panel">
                  <summary>Sửa đăng ký</summary>
                  <SubscriptionForm libraries={reachable(user.roles, lite.libraries)} vendors={lite.vendors} current={subscription} />
                </details>
                <CancelButton id={id} title={subscription.title} />
              </>
            )}
          </>
        )}
      >
        {trouble > 0 && tab !== 'thieu-dong' && <Notice tone="bad">{trouble} số chậm hoặc đang đòi. <a href={href('thieu-dong')}>Xem số thiếu và đòi số</a></Notice>}
        {!active && <Notice tone="warn">Đăng ký này {(SUBSCRIPTION_STATUS[subscription.status] ?? '').toLowerCase()}, không sinh số mới và việc nền không đánh dấu chậm.</Notice>}
        {tab === 'chu-ky' && <PatternPanel id={id} pattern={pattern} hasIssues={Object.keys(counts).length > 0} active={active} />}
        {tab === 'nhan-so' && (!pattern
          ? <EmptyState title="Chưa có chu kỳ phát hành" action={<a className="ul-btn" href={href('chu-ky')}>Đặt chu kỳ</a>}>Đặt chu kỳ và sinh số dự kiến thì mới có số để nhận.</EmptyState>
          : <ReceivePanel issues={issues} electronic={subscription.medium === 'electronic'} showAll={showAll} />)}
        {tab === 'thieu-dong' && (
          <>
            <ClaimsPanel issues={issues} vendorId={subscription.vendorId} />
            <BindingsPanel id={id} issues={issues} bindings={bindings} />
          </>
        )}
      </DetailPage>
    </Shell>
  );
}
