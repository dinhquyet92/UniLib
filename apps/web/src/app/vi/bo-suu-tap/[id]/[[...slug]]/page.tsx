import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { browseFrom, type CollectionPage } from '../../../../../features/duyet-kho/api';
import { CardList, collectionPath, Head, Notice, Pager, RESET, Unavailable } from '../../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../../features/duyet-kho/query';
import { origin } from '../../../../../features/seo/serve';

type Props = { params: Promise<{ id: string; slug?: string[] }>; searchParams: SearchParams };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Feed RSS và Atom của bộ sưu tập (gồm bộ con), khai ở <link rel="alternate"> để trình đọc tin tự phát hiện. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  if (!UUID.test(id)) return { title: 'Bộ sưu tập' };
  const base = await origin();
  return {
    title: 'Bộ sưu tập',
    alternates: { types: { 'application/rss+xml': `${base}/feeds/bo-suu-tap/${id}.xml`, 'application/atom+xml': `${base}/feeds/bo-suu-tap/${id}.atom` } },
  };
}

export default async function CollectionView({ params, searchParams }: Props) {
  const { id, slug } = await params;
  if (!UUID.test(id)) notFound();
  const { cursor, back } = await paging(searchParams);
  const found = await browseFrom<CollectionPage>(`/v1/collections/${id}`, cursor);
  // Mã lạ hoặc bộ sưu tập đã xoá: 404, không chuyển về trang chủ.
  if (!found.ok && found.reason === 'missing') notFound();
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { href: '/vi/bo-suu-tap', label: 'Bộ sưu tập' }];
  if (!found.ok) return <><Head title="Bộ sưu tập" trail={trail} /><Unavailable /></>;
  const { collection, ancestors, children, items, nextCursor } = found.data;
  const path = collectionPath(id, collection.name.vi);
  // Tên đổi thì địa chỉ cũ chuyển hướng vĩnh viễn.
  if (`/vi/bo-suu-tap/${id}${slug ? `/${slug.join('/')}` : ''}` !== path) permanentRedirect(path);
  return (
    <>
      <Head
        title={collection.name.vi}
        trail={[...trail, ...ancestors.map((node) => ({ href: collectionPath(node.id, node.name.vi), label: node.name.vi })), { label: collection.name.vi }]}
      >
        <p>{collection.countTotal > 0 ? `${collection.countTotal.toLocaleString('vi')} tài liệu, kể cả bộ sưu tập con` : 'Chưa có tài liệu'}</p>
        <p className="muted">
          Theo dõi tài liệu mới: <a href={`/feeds/bo-suu-tap/${id}.xml`} type="application/rss+xml">RSS</a>, <a href={`/feeds/bo-suu-tap/${id}.atom`} type="application/atom+xml">Atom</a>
        </p>
      </Head>
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        {children.length > 0 && (
          <nav className="subcollections" aria-label="Bộ sưu tập con">
            <h2>Bộ sưu tập con</h2>
            <ul className="entries">
              {children.map((node) => (
                <li key={node.id}>
                  <a href={collectionPath(node.id, node.name.vi)}>{node.name.vi}</a>
                  <small>{node.countTotal.toLocaleString('vi')}</small>
                </li>
              ))}
            </ul>
          </nav>
        )}
        {items.length === 0 ? <p>Chưa có tài liệu.</p> : <CardList cards={items} />}
        <Pager path={path} query={{}} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={nextCursor} />
      </main>
    </>
  );
}
