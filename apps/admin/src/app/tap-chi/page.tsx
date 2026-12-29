import { EmptyState, FilterBar, ListPage, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { type ListRow, MEDIUM, SERIALS_CLERK, showDate, SUBSCRIPTION_STATUS, type VendorLite } from '../../features/tap-chi/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Tạp chí định kỳ' };

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

/** Danh sách đăng ký tạp chí (docs/dac-ta/serials-bo-sung.md, mục 4.1). */
export default async function SerialsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const query = await searchParams;
  const [status, vendor, late] = [one(query.trang_thai), one(query.ncc), one(query.cham) === '1'];
  const { user, token } = await requireRole(SERIALS_CLERK, '/tap-chi');
  const host = await currentHost();
  const params = new URLSearchParams({ ...(status && { status }), ...(vendor && { vendor }), ...(late && { late: '1' }) });
  const data = await callApi<{ enabled: boolean; subscriptions: ListRow[]; lateTotal: number }>(host, `/v1/serials/subscriptions?${params}`, { token });
  const vendors = data.enabled ? (await callApi<{ vendors: VendorLite[] }>(host, '/v1/serials/vendors-lite', { token })).vendors : [];
  const filtered = Boolean(status || vendor || late);
  return (
    <Shell user={user} at="/tap-chi">
      <ListPage
        title="Tạp chí định kỳ"
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Tạp chí định kỳ' }]}
        lead="Đăng ký tạp chí in và điện tử: chu kỳ phát hành, nhận từng số, đòi số thiếu, đóng tập."
        actions={data.enabled ? <a className="ul-btn" href="/tap-chi/moi">Thêm đăng ký</a> : undefined}
        filters={data.enabled && (data.subscriptions.length > 0 || filtered) ? (
          <FilterBar>
            <form method="get" className="ul-actions">
              <label>Trạng thái{' '}
                <select name="trang_thai" defaultValue={status}>
                  <option value="">Tất cả</option>
                  {Object.entries(SUBSCRIPTION_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Nhà cung cấp{' '}
                <select name="ncc" defaultValue={vendor}>
                  <option value="">Tất cả</option>
                  {vendors.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label><input type="checkbox" name="cham" value="1" defaultChecked={late} /> Có số chậm</label>
              <button type="submit">Lọc</button>
            </form>
          </FilterBar>
        ) : undefined}
      >
        {!data.enabled && <Notice tone="warn">Tính năng chưa bật. Quản trị trường bật “Tạp chí định kỳ” ở mục Tính năng.</Notice>}
        {data.enabled && data.lateTotal > 0 && (
          <Notice tone="bad">{data.lateTotal} số chậm quá hạn đòi. <a href="/tap-chi?cham=1">Xem các đăng ký có số chậm</a></Notice>
        )}
        {data.enabled && data.subscriptions.length === 0 && (
          filtered
            ? <EmptyState title="Không có đăng ký nào khớp">Thử bỏ bớt điều kiện lọc.</EmptyState>
            : <EmptyState title="Chưa có đăng ký tạp chí nào" action={<a className="ul-btn" href="/tap-chi/moi">Thêm đăng ký</a>}>
              Mỗi đăng ký gắn với một biểu ghi tạp chí và một nhà cung cấp. Có đăng ký rồi mới đặt chu kỳ và nhận từng số.
            </EmptyState>
        )}
        {data.enabled && data.subscriptions.length > 0 && (
          <div className="scroll">
            <table>
              <thead>
                <tr><th scope="col">Nhan đề</th><th scope="col">ISSN</th><th scope="col">Nhà cung cấp</th><th scope="col">Loại</th><th scope="col">Trạng thái</th><th scope="col">Số kế tiếp dự kiến</th><th scope="col">Số chậm</th></tr>
              </thead>
              <tbody>
                {data.subscriptions.map((row) => (
                  <tr key={row.id}>
                    <th scope="row"><a href={`/tap-chi/${row.id}`}>{row.title}</a></th>
                    <td>{row.issn ?? ''}</td>
                    <td>{row.vendorName ?? 'Chưa chọn'}</td>
                    <td>{MEDIUM[row.medium]}</td>
                    <td>{SUBSCRIPTION_STATUS[row.status]}</td>
                    <td>{row.nextLabel ? `${row.nextLabel}, ${showDate(row.nextExpectedOn)}` : row.hasPattern ? 'Chưa sinh số' : 'Chưa đặt chu kỳ'}</td>
                    <td>{row.lateCount > 0 ? <Tag tone="bad">{row.lateCount} số</Tag> : 'Không'}</td>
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
