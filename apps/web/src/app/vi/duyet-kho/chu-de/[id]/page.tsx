import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { browseFrom, type LabelledCards } from '../../../../../features/duyet-kho/api';
import { CardList, Head, Notice, Pager, RESET, Unavailable } from '../../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../../features/duyet-kho/query';

type Props = { params: Promise<{ id: string }>; searchParams: SearchParams };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const metadata: Metadata = { title: 'Chủ đề' };

export default async function SubjectItems({ params, searchParams }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { cursor, back } = await paging(searchParams);
  const found = await browseFrom<LabelledCards>(`/v1/browse/subjects/${id}/items`, cursor);
  if (!found.ok && found.reason === 'missing') notFound();
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { href: '/vi/duyet-kho/chu-de', label: 'Chủ đề' }];
  if (!found.ok) return <><Head title="Chủ đề" trail={[...trail, { label: 'Tài liệu' }]} /><Unavailable /></>;
  const { items, nextCursor, label } = found.data;
  return (
    <>
      <Head title={label} trail={[...trail, { label }]} />
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        <CardList cards={items} />
        <Pager path={`/vi/duyet-kho/chu-de/${id}`} query={{}} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={nextCursor} />
      </main>
    </>
  );
}
