import { EmptyState, ListPage, Notice } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { open } from '../../../features/nha-cung-cap/load';
import { Orders } from '../../../features/nha-cung-cap/orders';
import { Sections } from '../../../features/nha-cung-cap/sections';
import type { Order, Vendor } from '../../../features/nha-cung-cap/types';

export const metadata: Metadata = { title: 'Đơn đặt' };

export default async function OrdersPage() {
  const { user, get } = await open('/nha-cung-cap/don-dat');
  const [{ enabled, orders }, { vendors }] = await Promise.all([get<{ enabled: boolean; orders: Order[] }>('orders'), get<{ vendors: Vendor[] }>('vendors')]);
  return (
    <Shell user={user} at="/nha-cung-cap">
      <ListPage
        title="Đơn đặt"
        crumbs={[{ label: 'Nhà cung cấp', href: '/nha-cung-cap' }, { label: 'Đơn đặt' }]}
        lead="Gắn nhà cung cấp cho đơn, xuất tệp CSV hoặc trang in rồi tự gửi cho họ. Hiện 100 đơn mới nhất."
        tabs={<Sections at="/nha-cung-cap/don-dat" enabled={enabled} />}
      >
        {vendors.length === 0 && <Notice tone="info">Chưa có nhà cung cấp nào để gắn. <a href="/nha-cung-cap">Thêm nhà cung cấp</a> trước.</Notice>}
        {orders.length ? <Orders orders={orders} vendors={vendors} />
          : <EmptyState title="Chưa có đơn đặt nào">Lập đơn từ các đề nghị đã duyệt ở mục <a href="/bo-sung">Bổ sung</a>.</EmptyState>}
      </ListPage>
    </Shell>
  );
}
