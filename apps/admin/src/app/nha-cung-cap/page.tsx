import { EmptyState, FilterBar, ListPage, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { open } from '../../features/nha-cung-cap/load';
import { Sections } from '../../features/nha-cung-cap/sections';
import { type Vendor, VENDOR_KINDS } from '../../features/nha-cung-cap/types';
import { VendorForm } from '../../features/nha-cung-cap/vendor-form';

export const metadata: Metadata = { title: 'Nhà cung cấp' };

/** Nhà cung cấp, quỹ, hoá đơn (docs/dac-ta/serials-bo-sung.md, mục 4.2). */
export default async function VendorsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, get } = await open('/nha-cung-cap');
  const { q } = await searchParams;
  const query = typeof q === 'string' ? q.trim() : '';
  const { enabled, vendors } = await get<{ enabled: boolean; vendors: Vendor[] }>(`vendors?q=${encodeURIComponent(query)}`);
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage
        title="Nhà cung cấp"
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Nhà cung cấp' }]}
        tabs={<Sections at="/nha-cung-cap" enabled={enabled} />}
        filters={(vendors.length > 0 || query) && (
          <FilterBar>
            <form className="search" action="/nha-cung-cap">
              <input name="q" type="search" defaultValue={query} aria-label="Tìm theo tên hoặc mã" placeholder="Tên hoặc mã" />
              <button type="submit">Tìm</button>
            </form>
          </FilterBar>
        )}
      >
        {vendors.length === 0 ? (
          query ? <EmptyState title="Không thấy nhà cung cấp nào">Thử tên khác, hoặc thêm mới ở bên dưới.</EmptyState>
            : <EmptyState title="Chưa có nhà cung cấp nào">Thêm nhà cung cấp trước, rồi mới gắn được vào đơn đặt và nhập được hoá đơn.</EmptyState>
        ) : (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Mã</th><th scope="col">Tên</th><th scope="col">Loại</th><th scope="col">Email</th><th scope="col">Điện thoại</th><th scope="col">Trạng thái</th></tr></thead>
              <tbody>
                {vendors.map((vendor) => (
                  <tr key={vendor.id}>
                    <td>{vendor.code}</td><td><a href={`/nha-cung-cap/${vendor.id}`}>{vendor.name}</a></td><td>{VENDOR_KINDS[vendor.kind]}</td>
                    <td>{vendor.email}</td><td>{vendor.phone}</td><td><Tag tone={vendor.active ? 'ok' : 'neutral'}>{vendor.active ? 'Đang dùng' : 'Ngừng dùng'}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <section className="panel" aria-labelledby="them">
          <h2 id="them">Thêm nhà cung cấp</h2>
          <VendorForm />
        </section>
      </ListPage>
    </Shell>
  );
}
