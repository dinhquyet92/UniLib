import { EmptyState, FilterBar, ListPage, Notice, Tabs, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import styles from '../../features/du-lieu-ca-nhan/du-lieu-ca-nhan.module.css';
import { UnmarkBox } from '../../features/du-lieu-ca-nhan/unmark-box';
import { dmy, dueOf, KIND, ROLE, type Row, STATE, type Tab, TAB_EMPTY, TAB_LABEL } from '../../features/du-lieu-ca-nhan/types';
import { ApiError, callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Yêu cầu dữ liệu cá nhân' };

const PATH = '/du-lieu-ca-nhan';
const TABS = Object.keys(TAB_LABEL) as Tab[];
const href = (tab: Tab, kind?: string) => {
  const query = new URLSearchParams({ ...(tab !== 'dang-xu-ly' && { xem: tab }), ...(kind && { loai: kind }) }).toString();
  return query ? `${PATH}?${query}` : PATH;
};

export default async function PrivacyRequests({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const tab: Tab = typeof raw.xem === 'string' && (TABS as string[]).includes(raw.xem) ? (raw.xem as Tab) : 'dang-xu-ly';
  const kind = typeof raw.loai === 'string' && Object.hasOwn(KIND, raw.loai) ? raw.loai : undefined;
  const { user, token } = await requireRole(ROLE, href(tab, kind));
  let rows: Row[] | null = null;
  try {
    rows = (await callApi<{ requests: Row[] }>(await currentHost(), `/v1/privacy/requests${kind ? `?kind=${kind}` : ''}`, { token })).requests;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  const crumbs = [{ label: 'Quản trị' }, { label: 'Yêu cầu dữ liệu cá nhân' }];
  if (!rows) {
    return (
      <Shell user={user} at={PATH}>
        <ListPage title="Yêu cầu dữ liệu cá nhân" crumbs={crumbs}>
          <Notice tone="info">Tính năng chưa bật cho trường này. Quản trị trường bật ở mục Tính năng sau khi pháp chế duyệt câu chữ.</Notice>
        </ListPage>
      </Shell>
    );
  }
  const now = Date.now();
  const open = rows.filter((row) => !row.closedAt);
  const groups: Record<Tab, Row[]> = {
    'dang-xu-ly': open,
    'qua-han': open.filter((row) => row.overdue),
    'da-dong': rows.filter((row) => row.closedAt),
  };
  const shown = groups[tab];
  const ackLate = open.filter((row) => row.ackOverdue).length;
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Yêu cầu dữ liệu cá nhân"
        crumbs={crumbs}
        lead="Hàng chờ sắp theo hạn. Người phụ trách không xem được nội dung ghi chú hay lịch sử đọc của bạn đọc."
        actions={<a className="button main" href={`${PATH}/ghi`}>Ghi yêu cầu tại quầy</a>}
        tabs={(
          <Tabs
            label="Trạng thái"
            items={TABS.map((value) => ({ label: TAB_LABEL[value], href: href(value, kind), current: value === tab, count: groups[value].length }))}
          />
        )}
        filters={(
          <FilterBar>
            <form method="get" action={PATH} className="row-buttons">
              {tab !== 'dang-xu-ly' && <input type="hidden" name="xem" value={tab} />}
              <label>Loại yêu cầu{' '}
                <select name="loai" defaultValue={kind ?? ''}>
                  <option value="">Tất cả</option>
                  {Object.entries(KIND).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <button type="submit">Lọc</button>
              {kind && <a className="button" href={href(tab)}>Bỏ lọc</a>}
            </form>
          </FilterBar>
        )}
      >
        {ackLate > 0 && tab === 'dang-xu-ly' && <Notice tone="warn">{ackLate} yêu cầu chưa được phản hồi trong 2 ngày làm việc.</Notice>}
        {shown.length === 0 ? (
          <EmptyState title={TAB_EMPTY[tab]}>{tab === 'dang-xu-ly' ? 'Yêu cầu của bạn đọc gửi từ trang Dữ liệu của tôi sẽ hiện ở đây. Người đến quầy thì ghi giúp bằng nút ở trên.' : undefined}</EmptyState>
        ) : (
          <div className="scroll">
            <table>
              <caption className="visually-hidden">Yêu cầu dữ liệu cá nhân, {TAB_LABEL[tab].toLowerCase()}</caption>
              <thead>
                <tr><th scope="col">Người</th><th scope="col">Loại</th><th scope="col">Trạng thái</th><th scope="col">Hạn</th><th scope="col">Người nhận</th></tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const due = dueOf(row, now);
                  return (
                    <tr key={row.id}>
                      <th scope="row" className={styles.who}>
                        <a href={`${PATH}/${row.id}`}>{row.personName}</a>
                        {row.personCode && <small>Mã {row.personCode}</small>}
                      </th>
                      <td>{KIND[row.kind] ?? row.kind}</td>
                      <td>{STATE[row.state] ?? row.state}{row.ackOverdue && <small>Chưa phản hồi, quá 2 ngày làm việc</small>}</td>
                      <td>
                        <Tag tone={due.tone}>{due.text}</Tag>
                        {!row.closedAt && <small>Hạn {dmy(row.extendedUntil ?? row.dueAt)}{row.extendedUntil && ' (đã gia hạn)'}</small>}
                      </td>
                      <td>{row.assigneeId ? 'Đã có người nhận' : 'Chưa có người nhận'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <UnmarkBox />
      </ListPage>
    </Shell>
  );
}
