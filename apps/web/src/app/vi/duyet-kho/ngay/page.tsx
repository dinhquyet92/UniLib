import type { Metadata } from 'next';
import { browse, browseFrom, type Cards, type YearEntry } from '../../../../features/duyet-kho/api';
import { CardList, EMPTY, EntryList, Head, href, Notice, Pager, RESET, Unavailable } from '../../../../features/duyet-kho/parts';
import { firstOf, paging, rawOf, type SearchParams } from '../../../../features/duyet-kho/query';

export const metadata: Metadata = { title: 'Duyệt theo ngày xuất bản' };
const PATH = '/vi/duyet-kho/ngay';

/** Không có ?nam: danh sách năm. ?nam=2020 hoặc ?nam=khong-ro: tài liệu của năm đó, theo con trỏ. */
export default async function Dates({ searchParams }: { searchParams: SearchParams }) {
  const raw = firstOf((await rawOf(searchParams)).nam);
  const year = raw === 'khong-ro' ? 'khong-ro' : raw && /^\d{4}$/.test(raw) ? raw : undefined;
  const { cursor, back } = await paging(searchParams);
  const trail = [{ href: '/', label: 'Trang chủ' }, { href: '/vi/duyet-kho', label: 'Duyệt kho' }];
  if (!year) {
    const years = await browse<{ items: YearEntry[] }>('/v1/browse/years');
    if (!years.ok) return <><Head title="Duyệt theo ngày xuất bản" trail={[...trail, { label: 'Ngày xuất bản' }]} /><Unavailable /></>;
    return (
      <>
        <Head title="Duyệt theo ngày xuất bản" trail={[...trail, { label: 'Ngày xuất bản' }]} />
        <main className="wide">
          {years.data.items.length === 0 ? <p>{EMPTY}</p> : (
            <EntryList entries={years.data.items.map(({ year: y, count }) => ({
              href: href(PATH, { nam: y ? String(y) : 'khong-ro' }), label: y ? `Năm ${y}` : 'Không rõ năm', count,
            }))} />
          )}
        </main>
      </>
    );
  }
  const label = year === 'khong-ro' ? 'Không rõ năm xuất bản' : `Năm ${year}`;
  const found = await browseFrom<Cards>(`/v1/browse/dates?year=${year === 'khong-ro' ? 'unknown' : year}`, cursor);
  const where = [...trail, { href: PATH, label: 'Ngày xuất bản' }, { label }];
  if (!found.ok) return <><Head title={label} trail={where} /><Unavailable /></>;
  return (
    <>
      <Head title={label} trail={where} />
      <main className="wide">
        {found.reset && <Notice>{RESET}</Notice>}
        {found.data.items.length === 0 ? <p>{EMPTY}</p> : <CardList cards={found.data.items} />}
        <Pager path={PATH} query={{ nam: year }} cursor={found.reset ? undefined : cursor} back={found.reset ? undefined : back} next={found.data.nextCursor} />
      </main>
    </>
  );
}
