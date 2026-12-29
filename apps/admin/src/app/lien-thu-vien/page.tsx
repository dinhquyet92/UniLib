import { EmptyState, FilterBar, ListPage, Notice, Pager, Tabs, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import '../../features/lien-thu-vien/lien-thu-vien.css';
import {
  dayOf, ILL_LIBRARIAN, isState, KINDS, type Listing, money, nameOf, type Partner, PATH, type Role, ROLES, STATES,
} from '../../features/lien-thu-vien/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Liên thư viện' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function IllRequests({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const role: Role = raw.role === 'lender' ? 'lender' : 'borrower';
  const id = (value: unknown) => (typeof value === 'string' && UUID.test(value) ? value : '');
  const filters = { state: isState(raw.state) ? raw.state : '', libraryId: id(raw.libraryId), partnerId: id(raw.partnerId) };
  const page = typeof raw.page === 'string' && /^[1-9]\d{0,3}$/.test(raw.page) ? Number(raw.page) : 1;
  const query = (to: number, of: Role = role, keep: Record<string, string> = filters) =>
    new URLSearchParams({ role: of, ...Object.fromEntries(Object.entries(keep).filter(([, value]) => value)), ...(to > 1 && { page: String(to) }) }).toString();
  const { user, token } = await requireRole(ILL_LIBRARIAN, `${PATH}?${query(page)}`);
  const host = await currentHost();
  const [list, { partners }] = await Promise.all([
    callApi<Listing>(host, `/v1/ill/requests?${query(page)}`, { token }), callApi<{ partners: Partner[] }>(host, '/v1/ill/partners', { token }),
  ]);
  const filtered = Object.values(filters).some(Boolean) || page > 1;
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Liên thư viện"
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Liên thư viện' }]}
        lead="Mượn sách, xin bản sao của thư viện ngoài cho bạn đọc, và cho thư viện ngoài mượn. Sách giữa các cơ sở của trường thì dùng điều chuyển ở quầy."
        actions={<><a className="button" href={`${PATH}/doi-tac`}>Đối tác</a>{list.enabled && <a className="button main" href={`${PATH}/moi?role=${role}`}>Tạo yêu cầu</a>}</>}
        tabs={<Tabs label="Chiều mượn" items={(['borrower', 'lender'] as const).map((of) => ({ label: ROLES[of], href: `${PATH}?${query(1, of, {})}`, current: of === role, count: list.open[of] }))} />}
        filters={(
          <form method="get" className="ill-filters">
            <FilterBar>
              <input type="hidden" name="role" value={role} />
              <label>Trạng thái
                <select name="state" defaultValue={filters.state}>
                  <option value="">Tất cả</option>
                  {Object.entries(STATES).map(([value, [label]]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Cơ sở
                <select name="libraryId" defaultValue={filters.libraryId}>
                  <option value="">Tất cả</option>
                  {list.libraries.map((library) => <option key={library.id} value={library.id}>{nameOf(library.name)}</option>)}
                </select>
              </label>
              <label>Đối tác
                <select name="partnerId" defaultValue={filters.partnerId}>
                  <option value="">Tất cả</option>
                  {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
                </select>
              </label>
              <button type="submit">Lọc</button>
            </FilterBar>
          </form>
        )}
        pager={list.total > 0 && <Pager page={list.page} pageSize={list.pageSize} total={list.total} href={(to) => `${PATH}?${query(to)}`} />}
      >
        {!list.enabled && (
          <Notice>Trường chưa bật tính năng này nên không tạo được yêu cầu mới, và bạn đọc không thấy mục Liên thư viện. Quản trị trường bật ở Quản trị, mục Tính năng. Yêu cầu đang dở vẫn xử lý được.</Notice>
        )}
        {list.requests.length === 0 ? (
          <EmptyState title={filtered ? 'Không có yêu cầu nào khớp' : 'Chưa có yêu cầu liên thư viện'} action={filtered && <a className="button" href={`${PATH}?${query(1, role, {})}`}>Bỏ lọc</a>}>
            {filtered ? 'Thử bỏ bớt điều kiện lọc.' : role === 'borrower' ? 'Yêu cầu bạn đọc gửi từ trang Tài khoản hiện ở đây.' : 'Khi thư viện khác hỏi mượn, hãy tạo yêu cầu để giữ sách và theo dõi hạn trả.'}
          </EmptyState>
        ) : (
          <div className="scroll ill-list" tabIndex={0} role="region" aria-label="Yêu cầu liên thư viện">
            <table>
              <thead><tr><th scope="col">Trạng thái</th><th scope="col">Tài liệu</th><th scope="col">Đối tác</th><th scope="col">Hạn trả</th><th scope="col">Phí</th></tr></thead>
              <tbody>
                {list.requests.map((request) => (
                  <tr key={request.id}>
                    <td>{request.overdue ? <Tag tone="bad">Quá hạn</Tag> : <Tag tone={STATES[request.state][1]}>{STATES[request.state][0]}</Tag>}</td>
                    <th scope="row">
                      <a href={`${PATH}/${request.id}`}>{request.title}</a>
                      <div className="muted">
                        {[request.author, KINDS[request.kind], request.personName && `${request.personName}${request.personCode ? ` (${request.personCode})` : ''}`, nameOf(request.library) || 'Chưa cơ sở nào nhận']
                          .filter(Boolean).join(' · ')}
                      </div>
                    </th>
                    <td>{request.partner ?? 'Chưa chọn'}</td>
                    <td className={request.overdue ? 'ill-late' : undefined}>{request.dueAt ? dayOf(request.dueAt) : ''}</td>
                    <td>{request.feeAmount !== null && money(request.feeAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListPage>
    </Shell>
  );
}
