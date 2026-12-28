import type { Metadata } from 'next';
import { origin } from '../../../features/seo/serve';
import { browse, type CollectionNode, type YearEntry } from '../../../features/duyet-kho/api';
import { BUSY, Head } from '../../../features/duyet-kho/parts';

export const dynamic = 'force-dynamic'; // nội dung theo trường của tên miền

/** Feed tài liệu mới của cả kho, khai ở <link rel="alternate">. */
export async function generateMetadata(): Promise<Metadata> {
  const base = await origin();
  return {
    title: 'Duyệt kho',
    description: 'Duyệt tài liệu công khai theo bộ sưu tập, tác giả, nhan đề, năm và chủ đề.',
    alternates: { types: { 'application/rss+xml': `${base}/feeds/moi-nhat.xml`, 'application/atom+xml': `${base}/feeds/moi-nhat.atom` } },
  };
}

export default async function BrowseHome() {
  const [years, collections] = await Promise.all([
    browse<{ items: YearEntry[] }>('/v1/browse/years'),
    browse<{ items: CollectionNode[] }>('/v1/collections'),
  ]);
  const total = years.ok ? years.data.items.reduce((sum, { count }) => sum + count, 0) : null;
  const roots = collections.ok ? collections.data.items.filter(({ parentId }) => !parentId).length : null;
  const entries = [
    { href: '/vi/bo-suu-tap', label: 'Bộ sưu tập', note: roots === null ? null : `${roots.toLocaleString('vi')} bộ sưu tập gốc` },
    { href: '/vi/duyet-kho/tac-gia', label: 'Tác giả', note: 'Theo chữ cái đầu của tên' },
    { href: '/vi/duyet-kho/nhan-de', label: 'Nhan đề', note: total === null ? null : `${total.toLocaleString('vi')} tài liệu` },
    { href: '/vi/duyet-kho/ngay', label: 'Ngày xuất bản', note: years.ok ? `${years.data.items.filter(({ year }) => year).length.toLocaleString('vi')} năm` : null },
    { href: '/vi/duyet-kho/chu-de', label: 'Chủ đề', note: 'Theo chữ cái đầu của chủ đề' },
  ];
  return (
    <>
      <Head title="Duyệt kho" trail={[{ href: '/', label: 'Trang chủ' }, { label: 'Duyệt kho' }]} />
      <main className="wide">
        {!years.ok && !collections.ok && <p className="notice" role="status">{BUSY}</p>}
        <ul className="entry-points">
          {entries.map(({ href, label, note }) => (
            <li key={href}>
              <a href={href}>
                <strong>{label}</strong>
                {note && <span className="muted">{note}</span>}
              </a>
            </li>
          ))}
        </ul>
      </main>
    </>
  );
}
