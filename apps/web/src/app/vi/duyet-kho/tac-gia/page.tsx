import type { Metadata } from 'next';
import { type AuthorEntry, browseFrom, type Entries } from '../../../../features/duyet-kho/api';
import { EMPTY, EntryList, Head, Letters, Notice, Pager, RESET, Unavailable } from '../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../features/duyet-kho/query';

export const metadata: Metadata = { title: 'Duyệt theo tác giả' };
const PATH = '/vi/duyet-kho/tac-gia';

export default async function Authors({ searchParams }: { searchParams: SearchParams }) {
  const { letter, cursor, back } = await paging(searchParams);
  const found = await browseFrom<Entries<AuthorEntry>>(`/v1/browse/authors${letter ? `?from=${letter}` : ''}`, cursor);
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { label: 'Tác giả' }];
  if (!found.ok) return <><Head title="Duyệt theo tác giả" trail={trail} /><Unavailable /></>;
  const { items, nextCursor } = found.data;
  const reset = found.reset;
  return (
    <>
      <Head title="Duyệt theo tác giả" trail={trail} />
      <main className="wide">
        {reset && <Notice>{RESET}</Notice>}
        <Letters path={PATH} current={letter} />
        {items.length === 0 ? <p>{EMPTY}</p> : (
          <EntryList entries={items.map(({ key, label, count }) => ({ href: `${PATH}/${encodeURIComponent(key)}`, label, count }))} />
        )}
        <Pager path={PATH} query={{ 'bat-dau': letter }} cursor={reset ? undefined : cursor} back={reset ? undefined : back} next={nextCursor} />
      </main>
    </>
  );
}
