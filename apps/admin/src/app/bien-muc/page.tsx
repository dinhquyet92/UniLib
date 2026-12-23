import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { callApi } from '../../lib/api';
import { currentHost, requireCataloger } from '../../lib/auth';
import { KINDS, VISIBILITY, type Visibility, when } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Biểu ghi' };

interface Row {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly publishedYear: number | null;
  readonly visibility: Visibility;
  readonly updatedAt: string;
  readonly authors: string[];
  readonly copies: number;
}
const FILTERS: [string, string][] = [['', 'Tất cả'], ...Object.entries(VISIBILITY)];

export default async function Records({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const q = one('q').slice(0, 200);
  const status = one('status') in VISIBILITY ? one('status') : '';
  const page = /^[1-9]\d{0,2}$/.test(one('page')) ? Math.min(400, Number(one('page'))) : 1;
  const address = (change: Record<string, string | number>) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ q, status, page: 1, ...change })) if (value && value !== 1) query.set(name, String(value));
    return `/bien-muc${query.size ? `?${query}` : ''}`;
  };
  const { user, token } = await requireCataloger(address({ page }));
  const query = new URLSearchParams({ q, ...(status && { status }), page: String(page) });
  const { records, more } = await callApi<{ records: Row[]; more: boolean }>(await currentHost(), `/v1/cataloging/records?${query}`, { token });
  const exportAt = (format: string) => `/api/bien-muc/export?${new URLSearchParams({ q, ...(status && { status }), format })}`;
  return (
    <Shell user={user} at="/bien-muc">
      <div className="head">
        <h1>Biểu ghi</h1>
        <a className="button main" href="/bien-muc/moi">Thêm biểu ghi</a>
      </div>
      <form role="search" action="/bien-muc" className="search">
        <label htmlFor="q" className="visually-hidden">Tìm biểu ghi</label>
        <input id="q" name="q" type="search" maxLength={200} defaultValue={q} placeholder="Nhan đề, tác giả, ISBN hoặc mã vạch" />
        {status && <input type="hidden" name="status" value={status} />}
        <button type="submit">Tìm</button>
      </form>
      <ul className="filters" aria-label="Lọc theo trạng thái">
        {FILTERS.map(([value, label]) => (
          <li key={value}><a href={address({ status: value })} aria-current={value === status ? 'true' : undefined}>{label}</a></li>
        ))}
      </ul>
      {records.length === 0 ? (
        <p className="empty">
          {q || status ? 'Không có biểu ghi nào khớp. Thử bớt từ hoặc chọn “Tất cả”.' : 'Chưa có biểu ghi nào. Bắt đầu bằng nút “Thêm biểu ghi” hoặc nhập một tệp MARC.'}
        </p>
      ) : (
        <ul className="records">
          {records.map((row) => (
            <li key={row.id}>
              <div>
                <h2><a href={`/bien-muc/${row.id}`}>{row.title}{row.subtitle && `: ${row.subtitle}`}</a></h2>
                <p>{[row.authors.slice(0, 3).join('; ') + (row.authors.length > 3 ? '…' : ''), row.publishedYear, KINDS[row.kind]].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="record-side">
                <span className={`tag ${row.visibility}`}>{VISIBILITY[row.visibility]}</span>
                <small>{row.copies ? `${row.copies} bản in` : 'Chưa có bản in'}</small>
                <small>Sửa lúc {when(row.updatedAt)}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="under">
        <nav aria-label="Trang">
          {page > 1 && <a className="button" href={address({ page: page - 1 })}>Trang trước</a>}
          {more && page < 400 && <a className="button" href={address({ page: page + 1 })}>Trang sau</a>}
        </nav>
        {records.length > 0 && (
          <p className="muted">
            Xuất danh sách này: <a href={exportAt('iso2709')} download>MARC (.mrc)</a> hoặc <a href={exportAt('marcxml')} download>MARCXML</a>
          </p>
        )}
      </div>
    </Shell>
  );
}
