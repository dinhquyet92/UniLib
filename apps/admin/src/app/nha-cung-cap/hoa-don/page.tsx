import { EmptyState, FilterBar, ListPage, Pager } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { InvoiceTable } from '../../../features/nha-cung-cap/invoice-table';
import { open } from '../../../features/nha-cung-cap/load';
import { Sections } from '../../../features/nha-cung-cap/sections';
import { INVOICE_STATUS, type InvoiceRow, type Vendor, type Year } from '../../../features/nha-cung-cap/types';

export const metadata: Metadata = { title: 'Hoá đơn' };

interface View { readonly enabled: boolean; readonly page: number; readonly pageSize: number; readonly total: number; readonly invoices: readonly InvoiceRow[] }

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, get } = await open('/nha-cung-cap/hoa-don');
  const raw = await searchParams;
  const pick = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const filter = { status: pick('trang-thai'), year: pick('nam'), vendor: pick('ncc') };
  const [view, { vendors }, { years }] = await Promise.all([
    get<View>(`invoices?${new URLSearchParams({ ...filter, page: pick('trang') || '1' })}`), get<{ vendors: Vendor[] }>('vendors'), get<{ years: Year[] }>('fiscal-years'),
  ]);
  const filtered = Object.values(filter).some(Boolean);
  const ready = vendors.some(({ active }) => active) && years.some(({ status }) => status === 'open');
  const add = <a className="button main" href="/nha-cung-cap/hoa-don/moi">Nhập hoá đơn</a>;
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage
        title="Hoá đơn"
        crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: 'Hoá đơn' }]}
        actions={ready && add}
        tabs={<Sections at="/nha-cung-cap/hoa-don" enabled={view.enabled} />}
        filters={(view.total > 0 || filtered) && (
          <form action="/nha-cung-cap/hoa-don">
            <FilterBar>
              <label>Trạng thái<select name="trang-thai" defaultValue={filter.status}><option value="">Tất cả</option>{Object.entries(INVOICE_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label>Năm<select name="nam" defaultValue={filter.year}><option value="">Tất cả</option>{years.map(({ year }) => <option key={year}>{year}</option>)}</select></label>
              <label>Nhà cung cấp<select name="ncc" defaultValue={filter.vendor}><option value="">Tất cả</option>{vendors.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
              <button type="submit">Lọc</button>
            </FilterBar>
          </form>
        )}
        pager={view.total > view.pageSize && (
          <Pager page={view.page} pageSize={view.pageSize} total={view.total}
            href={(page) => `/nha-cung-cap/hoa-don?${new URLSearchParams({ 'trang-thai': filter.status, nam: filter.year, ncc: filter.vendor, trang: String(page) })}`} />
        )}
      >
        {view.invoices.length ? <InvoiceTable invoices={view.invoices} />
          : filtered ? <EmptyState title="Không có hoá đơn nào khớp">Bỏ bớt điều kiện lọc.</EmptyState>
            : vendors.length === 0 ? <EmptyState title="Chưa nhập được hoá đơn" action={<a className="button main" href="/nha-cung-cap">Thêm nhà cung cấp</a>}>Hoá đơn phải thuộc một nhà cung cấp, hãy thêm nhà cung cấp trước.</EmptyState>
              : !ready ? <EmptyState title="Chưa nhập được hoá đơn" action={<a className="button main" href="/nha-cung-cap/quy">Mở năm tài chính</a>}>Cần một năm tài chính đang mở, có quỹ để chia tiền.</EmptyState>
                : <EmptyState title="Chưa có hoá đơn nào" action={add}>Nhập hoá đơn khi nhà cung cấp giao hàng.</EmptyState>}
      </ListPage>
    </Shell>
  );
}
