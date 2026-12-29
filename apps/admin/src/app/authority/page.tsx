import { EmptyState, FilterBar, ListPage, Pager, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { requireAuthority } from '../../features/authority/access';
import { count, type Kind, KIND_LABELS, type Row } from '../../features/authority/types';
import { callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';

export const metadata: Metadata = { title: 'Tên tác giả, đề mục' };

const TABS: [Kind | '', string][] = [['', 'Tất cả'], ...(Object.entries(KIND_LABELS) as [Kind, string][])];

export default async function AuthorityList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const q = one('q').slice(0, 200);
  const kind = Object.hasOwn(KIND_LABELS, one('loai')) ? (one('loai') as Kind) : '';
  const page = /^[1-9]\d{0,2}$/.test(one('trang')) ? Number(one('trang')) : 1;
  const address = (change: { loai?: string; trang?: number }) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ q, loai: kind, trang: 1, ...change })) if (value && value !== 1) query.set(name, String(value));
    return `/authority${query.size ? `?${query}` : ''}`;
  };
  const { user, token } = await requireAuthority(address({ trang: page }));
  const list = await callApi<{ pageSize: number; total: number; authorities: Row[] }>(
    await currentHost(), `/v1/authority?${new URLSearchParams({ q, kind, page: String(page) })}`, { token });
  return (
    <Shell user={user} at="/authority">
      <ListPage
        title="Tên tác giả, đề mục"
        crumbs={[{ label: 'Kho tài liệu' }, { label: 'Tên tác giả, đề mục' }]}
        lead="Tên chuẩn giúp gom mọi cách viết của một tác giả hay đề mục về một chỗ khi bạn đọc tìm và duyệt."
        actions={<a className="button main" href="/authority/moi">Thêm tên chuẩn</a>}
        tabs={<Tabs label="Lọc theo loại" items={TABS.map(([value, label]) => ({ label, href: address({ loai: value }), current: value === kind }))} />}
        filters={(
          <FilterBar>
            <form action="/authority" className="search" style={{ flex: '1 1 320px' }}>
              <label htmlFor="q" className="visually-hidden">Tìm tên</label>
              <input id="q" name="q" type="search" maxLength={200} defaultValue={q} placeholder="Tên chuẩn hoặc tên khác, không cần dấu" />
              {kind && <input type="hidden" name="loai" value={kind} />}
              <button type="submit">Tìm</button>
            </form>
          </FilterBar>
        )}
        pager={<Pager page={page} pageSize={list.pageSize} total={list.total} href={(to) => address({ trang: to })} />}
      >
        {list.authorities.length === 0 ? (
          <EmptyState title={q || kind ? 'Không có tên nào khớp' : 'Chưa có tên chuẩn nào'} action={<a className="button" href="/authority/moi">Thêm tên chuẩn</a>}>
            {q || kind ? 'Thử bớt từ, hoặc chọn “Tất cả”.' : 'Đề mục tự có khi biên mục tài liệu. Tên tác giả thì thêm ở đây rồi nối trong biểu ghi.'}
          </EmptyState>
        ) : (
          <div className="scroll" role="region" aria-label="Danh sách tên chuẩn" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Tên chuẩn</th><th scope="col">Loại</th><th scope="col">Tên khác</th><th scope="col">Tài liệu</th></tr></thead>
              <tbody>
                {list.authorities.map((row) => (
                  <tr key={row.id}>
                    <th scope="row"><a href={`/authority/${row.id}`}>{row.label}</a></th>
                    <td>{KIND_LABELS[row.kind]}{row.inSchool && ' (trong trường)'}</td>
                    <td>{row.variants.slice(0, 3).join('; ')}{row.variants.length > 3 && ` và ${row.variants.length - 3} tên nữa`}</td>
                    <td>{count(row.records)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListPage>
    </Shell>
  );
}
