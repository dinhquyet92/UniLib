import type { Metadata } from 'next';
import { browseFrom, type Entries, type SubjectEntry } from '../../../../features/duyet-kho/api';
import { EMPTY, EntryList, Head, Letters, Notice, Pager, RESET, Unavailable } from '../../../../features/duyet-kho/parts';
import { paging, type SearchParams } from '../../../../features/duyet-kho/query';

export const metadata: Metadata = { title: 'Duyệt theo chủ đề' };
const PATH = '/vi/duyet-kho/chu-de';

export default async function Subjects({ searchParams }: { searchParams: SearchParams }) {
  const { letter, cursor, back } = await paging(searchParams);
  const found = await browseFrom<Entries<SubjectEntry>>(`/v1/browse/subjects${letter ? `?from=${letter}` : ''}`, cursor);
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }, { label: 'Chủ đề' }];
  if (!found.ok) return <><Head title="Duyệt theo chủ đề" trail={trail} /><Unavailable /></>;
  return (
    <>
      <Head title="Duyệt theo chủ đề" trail={trail} />
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        <Letters path={PATH} current={letter} />
        {found.data.items.length === 0 ? <p>{EMPTY}</p> : (
          <EntryList entries={found.data.items.map(({ authorityId, label, count }) => ({ href: `${PATH}/${authorityId}`, label, count }))} />
        )}
        <Pager path={PATH} query={{ 'bat-dau': letter }} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={found.data.nextCursor} />
      </main>
    </>
  );
}
