import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { callApi } from '../../lib/api';
import { currentHost, requireCataloger } from '../../lib/auth';
import { KINDS, VISIBILITY, type Visibility } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Trợ lý biên mục' };

interface Row {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly publishedYear: number | null;
  readonly visibility: Visibility;
  readonly authors: string[];
}

export default async function PickRecord({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const q = one('q').slice(0, 200);
  const page = /^[1-9]\d{0,2}$/.test(one('page')) ? Math.min(400, Number(one('page'))) : 1;
  const address = (to: number) => {
    const query = new URLSearchParams({ ...(q && { q }), ...(to > 1 && { page: String(to) }) });
    return `/tro-ly-bien-muc${query.size ? `?${query}` : ''}`;
  };
  const { user, token } = await requireCataloger(address(page));
  const query = new URLSearchParams({ q, page: String(page) });
  const { records, more } = await callApi<{ records: Row[]; more: boolean }>(await currentHost(), `/v1/cataloging/records?${query}`, { token });
  return (
    <Shell user={user} at="/tro-ly-bien-muc">
      <div className="head"><h1>Trợ lý biên mục</h1></div>
      <p className="muted lead">Chọn một biểu ghi để xin gợi ý đề mục, từ khoá và tóm tắt.</p>
      <form role="search" action="/tro-ly-bien-muc" className="search">
        <label htmlFor="q" className="visually-hidden">Tìm biểu ghi</label>
        <input id="q" name="q" type="search" maxLength={200} defaultValue={q} placeholder="Nhan đề, tác giả, ISBN hoặc mã vạch" />
        <button type="submit">Tìm</button>
      </form>
      {records.length === 0 ? (
        <p className="empty">{q ? 'Không có biểu ghi nào khớp. Thử bớt từ.' : 'Chưa có biểu ghi nào.'}</p>
      ) : (
        <ul className="records">
          {records.map((row) => (
            <li key={row.id}>
              <div>
                <h2><a href={`/tro-ly-bien-muc/${row.id}`}>{row.title}{row.subtitle && `: ${row.subtitle}`}</a></h2>
                <p>{[row.authors.slice(0, 3).join('; ') + (row.authors.length > 3 ? '…' : ''), row.publishedYear, KINDS[row.kind]].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="record-side"><span className={`tag ${row.visibility}`}>{VISIBILITY[row.visibility]}</span></div>
            </li>
          ))}
        </ul>
      )}
      <div className="under">
        <nav aria-label="Trang">
          {page > 1 && <a className="button" href={address(page - 1)}>Trang trước</a>}
          {more && page < 400 && <a className="button" href={address(page + 1)}>Trang sau</a>}
        </nav>
      </div>
    </Shell>
  );
}
