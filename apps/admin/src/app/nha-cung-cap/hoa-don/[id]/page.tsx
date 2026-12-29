import { ListPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../../components/shell';
import { InvoiceDetail } from '../../../../features/nha-cung-cap/invoice-detail';
import { invoiceForm, open } from '../../../../features/nha-cung-cap/load';
import { Sections } from '../../../../features/nha-cung-cap/sections';
import type { InvoiceView } from '../../../../features/nha-cung-cap/types';

export const metadata: Metadata = { title: 'Hoá đơn' };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const path = encodeURIComponent((await params).id);
  const { user, get } = await open(`/nha-cung-cap/hoa-don/${path}`);
  const view = await get<InvoiceView>(`invoices/${path}`);
  const title = `Hoá đơn ${view.invoice.invoiceNo}`;
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage
        title={title}
        crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: 'Hoá đơn', href: '/nha-cung-cap/hoa-don' }, { label: title }]}
        tabs={<Sections at="/nha-cung-cap/hoa-don" enabled={view.enabled} />}
      >
        <InvoiceDetail view={view} data={view.invoice.status === 'open' ? await invoiceForm(get) : null} />
      </ListPage>
    </Shell>
  );
}
