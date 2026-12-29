import type { Metadata } from 'next';
import { origin } from '../../../features/seo/serve';
import { browse, type CollectionNode } from '../../../features/duyet-kho/api';
import { collectionPath, Head, Unavailable } from '../../../features/duyet-kho/parts';

export const dynamic = 'force-dynamic'; // nội dung theo trường của tên miền

/** Feed tài liệu mới của cả kho, khai ở <link rel="alternate">. */
export async function generateMetadata(): Promise<Metadata> {
  const base = await origin();
  return {
    title: 'Bộ sưu tập',
    description: 'Cây bộ sưu tập của thư viện, kèm số tài liệu công khai.',
    alternates: { types: { 'application/rss+xml': `${base}/feeds/moi-nhat.xml`, 'application/atom+xml': `${base}/feeds/moi-nhat.atom` } },
  };
}

export default async function Collections() {
  const found = await browse<{ items: CollectionNode[] }>('/v1/collections');
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { label: 'Bộ sưu tập' }];
  if (!found.ok) return <><Head title="Bộ sưu tập" trail={trail} /><Unavailable /></>;
  const byParent = new Map<string | null, CollectionNode[]>();
  for (const node of found.data.items) byParent.set(node.parentId, [...(byParent.get(node.parentId) ?? []), node]);
  const roots = byParent.get(null) ?? [];
  return (
    <>
      <Head title="Bộ sưu tập" trail={trail} />
      <main className="wide">
        {roots.length === 0 ? <p>Thư viện chưa có bộ sưu tập nào.</p> : <Tree nodes={roots} byParent={byParent} depth={0} />}
      </main>
    </>
  );
}

/** Mở/đóng bằng <details>: chạy không cần JavaScript, và mọi liên kết đều có trong HTML cho máy tìm kiếm. */
function Tree({ nodes, byParent, depth }: { nodes: CollectionNode[]; byParent: Map<string | null, CollectionNode[]>; depth: number }) {
  return (
    <ul className={depth === 0 ? 'tree' : undefined}>
      {nodes.map((node) => {
        const children = byParent.get(node.id) ?? [];
        const link = (
          <>
            <a href={collectionPath(node.id, node.name.vi)}>{node.name.vi}</a>
            <small>{node.countTotal > 0 ? `${node.countTotal.toLocaleString('vi')} tài liệu` : 'Chưa có tài liệu'}</small>
          </>
        );
        return (
          <li key={node.id}>
            {children.length === 0 ? <div className="leaf">{link}</div> : (
              <details open={depth === 0}>
                <summary>{link}</summary>
                <Tree nodes={children} byParent={byParent} depth={depth + 1} />
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}
