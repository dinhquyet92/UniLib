import { EmptyState, ListPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../../components/shell';
import { InvoiceForm } from '../../../../features/nha-cung-cap/invoice-form';
import { invoiceForm, open } from '../../../../features/nha-cung-cap/load';

export const metadata: Metadata = { title: 'Nhập hoá đơn' };

export default async function NewInvoicePage() {
  const { user, get } = await open('/nha-cung-cap/hoa-don/moi');
  const data = await invoiceForm(get);
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage title="Nhập hoá đơn" crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: 'Hoá đơn', href: '/nha-cung-cap/hoa-don' }, { label: 'Nhập hoá đơn' }]}>
        {data.years.length ? <InvoiceForm data={data} />
          : <EmptyState title="Chưa có năm tài chính đang mở" action={<a className="button main" href="/nha-cung-cap/quy">Mở năm tài chính</a>}>Hoá đơn chỉ nhập được vào năm đang mở.</EmptyState>}
      </ListPage>
    </Shell>
  );
}
