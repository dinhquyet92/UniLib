import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { browseFrom, type LabelledCards } from '../../../../../features/duyet-kho/api';
import { CardList, Head, Notice, Pager, RESET, Unavailable } from '../../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../../features/duyet-kho/query';

type Props = { params: Promise<{ key: string }>; searchParams: SearchParams };

export const metadata: Metadata = { title: 'Tài liệu của tác giả' };

/** Khoá do API phát: "a:<mã authority>" hoặc "n:<khoá tên>". Tên hiển thị do API trả cùng danh sách. */
export default async function AuthorItems({ params, searchParams }: Props) {
  const key = decodeURIComponent((await params).key);
  const { cursor, back } = await paging(searchParams);
  const path = `/vi/duyet-kho/tac-gia/${encodeURIComponent(key)}`;
  const found = await browseFrom<LabelledCards>(`/v1/browse/authors/${encodeURIComponent(key)}/items`, cursor);
  if (!found.ok && found.reason === 'missing') notFound();
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { href: '/vi/duyet-kho/tac-gia', label: 'Tác giả' }];
  if (!found.ok) return <><Head title="Tài liệu của tác giả" trail={[...trail, { label: 'Tài liệu' }]} /><Unavailable /></>;
  const { items, nextCursor, label } = found.data;
  return (
    <>
      <Head title={label} trail={[...trail, { label }]} />
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        <CardList cards={items} />
        <Pager path={path} query={{}} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={nextCursor} />
      </main>
    </>
  );
}
