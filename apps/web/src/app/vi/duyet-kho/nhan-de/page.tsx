import type { Metadata } from 'next';
import { browseFrom, type Cards } from '../../../../features/duyet-kho/api';
import { CardList, EMPTY, Head, Letters, Notice, Pager, RESET, Unavailable } from '../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../features/duyet-kho/query';

export const metadata: Metadata = { title: 'Duyệt theo nhan đề' };
const PATH = '/vi/duyet-kho/nhan-de';

export default async function Titles({ searchParams }: { searchParams: SearchParams }) {
  const { letter, cursor, back } = await paging(searchParams);
  const found = await browseFrom<Cards>(`/v1/browse/titles${letter ? `?from=${letter}` : ''}`, cursor);
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { label: 'Nhan đề' }];
  if (!found.ok) return <><Head title="Duyệt theo nhan đề" trail={trail} /><Unavailable /></>;
  return (
    <>
      <Head title="Duyệt theo nhan đề" trail={trail} />
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        <Letters path={PATH} current={letter} />
        {found.data.items.length === 0 ? <p>{EMPTY}</p> : <CardList cards={found.data.items} />}
        <Pager path={PATH} query={{ 'bat-dau': letter }} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={found.data.nextCursor} />
      </main>
    </>
  );
}
