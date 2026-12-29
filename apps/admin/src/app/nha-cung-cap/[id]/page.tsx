import { DetailPage, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { InvoiceTable } from '../../../features/nha-cung-cap/invoice-table';
import { open } from '../../../features/nha-cung-cap/load';
import { Orders } from '../../../features/nha-cung-cap/orders';
import { Sections } from '../../../features/nha-cung-cap/sections';
import { day, type InvoiceRow, type Order, subscriptionStatus, type Vendor } from '../../../features/nha-cung-cap/types';
import { VendorForm } from '../../../features/nha-cung-cap/vendor-form';

export const metadata: Metadata = { title: 'Nhà cung cấp' };

interface View {
  readonly enabled: boolean;
  readonly vendor: Vendor;
  readonly subscriptions: readonly { readonly id: string; readonly title: string; readonly status: string; readonly startsOn: string; readonly endsOn: string | null }[];
  readonly invoices: readonly InvoiceRow[];
}

export default async function VendorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = encodeURIComponent(id);
  const { user, get } = await open(`/nha-cung-cap/${path}`);
  const { enabled, vendor, subscriptions, invoices } = await get<View>(`vendors/${path}`);
  const [{ orders }, { vendors }] = await Promise.all([get<{ orders: Order[] }>(`orders?vendor=${path}`), get<{ vendors: Vendor[] }>('vendors')]);
  return (
    <Shell user={user} at="/nha-cung-cap">
      <DetailPage
        title={vendor.name}
        crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: vendor.name }]}
        status={<>Mã {vendor.code} <Tag tone={vendor.active ? 'ok' : 'neutral'}>{vendor.active ? 'Đang dùng' : 'Ngừng dùng'}</Tag></>}
        tabs={<Sections at="/nha-cung-cap" enabled={enabled} />}
      >
        <section className="panel" aria-labelledby="hoa-don">
          <h2 id="hoa-don">Hoá đơn</h2>
          {invoices.length ? <InvoiceTable invoices={invoices} /> : <p className="empty">Chưa có hoá đơn nào.</p>}
        </section>
        <section className="panel" aria-labelledby="don-dat">
          <h2 id="don-dat">Đơn đặt</h2>
          {orders.length ? <Orders orders={orders} vendors={vendors} /> : <p className="empty">Chưa có đơn nào gắn với nhà cung cấp này. Gắn ở <a href="/nha-cung-cap/don-dat">thẻ Đơn đặt</a>.</p>}
        </section>
        <section className="panel" aria-labelledby="tap-chi">
          <h2 id="tap-chi">Đăng ký tạp chí</h2>
          {subscriptions.length ? (
            <ul>{subscriptions.map((s) => <li key={s.id}>{s.title}: {subscriptionStatus(s.status)}, từ {day(s.startsOn)}{s.endsOn && ` đến ${day(s.endsOn)}`}</li>)}</ul>
          ) : <p className="empty">Chưa có đăng ký tạp chí nào.</p>}
        </section>
        <section className="panel" aria-labelledby="sua">
          <h2 id="sua">Thông tin</h2>
          <VendorForm vendor={vendor} />
        </section>
      </DetailPage>
    </Shell>
  );
}
