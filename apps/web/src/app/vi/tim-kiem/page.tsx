import type { Metadata } from 'next';
import { AutoSubmit } from '../../../components/auto-submit';
import { Cover } from '../../../components/cover';
import { Marked } from '../../../components/marked';
import { SearchBox } from '../../../components/search-box';
import { search, type SearchPage, type SearchResult } from '../../../lib/catalog';
import { documentPath, KIND_GROUPS, kindLabel, languageLabel, ONLINE } from '../../../lib/labels';

const FACET_SIZE = 20; // khớp FACET_SIZE ở API (discovery/query.ts)
type Params = Promise<Record<string, string | string[] | undefined>>;
const FORM = 'tim-kiem';

async function read(searchParams: Params): Promise<URLSearchParams> {
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const name of ['q', 'kind', 'unit', 'author', 'subject', 'collection', 'period', 'lang', 'ready', 'sort', 'page']) {
    for (const value of [raw[name] ?? []].flat()) if (value) query.append(name, value);
  }
  return query;
}

export async function generateMetadata({ searchParams }: { searchParams: Params }): Promise<Metadata> {
  const q = (await read(searchParams)).get('q');
  // Tổ hợp bộ lọc sinh ra vô số địa chỉ trùng nội dung, nên không cho máy tìm kiếm lập chỉ mục.
  return { title: q ? `Tìm “${q}”` : 'Tìm tài liệu', robots: { index: false, follow: true } };
}

export default async function SearchResults({ searchParams }: { searchParams: Params }) {
  const query = await read(searchParams);
  const found = await search(query);
  const page = typeof found === 'string' ? null : found;
  return (
    <>
      <section className="band">
        <div className="wide">
          <SearchBox defaultValue={query.get('q') ?? ''} id={FORM} />
          {page?.accented && (
            <p>
              Đang tìm cả dạng có dấu: <strong>{page.accented}</strong>
            </p>
          )}
        </div>
      </section>
      {page ? <Results page={page} query={query} /> : (
        <main className="wide">
          <h1>{found === 'invalid' ? 'Địa chỉ tìm kiếm không đúng' : 'Tìm kiếm đang tạm gián đoạn'}</h1>
          <p>{found === 'invalid' ? 'Hãy tìm lại bằng ô phía trên.' : 'Hãy thử lại sau ít phút.'}</p>
        </main>
      )}
    </>
  );
}

function Results({ page, query }: { page: SearchPage; query: URLSearchParams }) {
  const filtered = ['kind', 'unit', 'author', 'subject', 'collection', 'period', 'lang', 'ready'].some((name) => query.has(name));
  const pages = Math.min(50, Math.ceil(page.total / page.pageSize));
  const at = (number: number) => {
    const next = new URLSearchParams(query);
    next.set('page', String(number));
    return `/vi/tim-kiem?${next}`;
  };
  return (
    <div className="wide results">
      {page.facets && <Filters facets={page.facets} query={query} />}
      <main>
        <div className="results-head">
          <h1>{page.total.toLocaleString('vi')} tài liệu</h1>
          {page.facets && (
            <label className="sort">
              Sắp xếp
              <select name="sort" form={FORM} defaultValue={query.get('sort') ?? 'relevance'} key={query.get('sort')}>
                <option value="relevance">Phù hợp nhất</option>
                <option value="newest">Mới nhất</option>
              </select>
            </label>
          )}
        </div>
        {page.mode === 'simple' && (
          <p className="notice" role="status">
            Tìm kiếm đầy đủ đang tạm gián đoạn. Hiện chỉ tìm theo nhan đề, tác giả, ISBN; các bộ lọc (loại, khoa, tác giả, chủ đề, bộ sưu tập, năm, ngôn ngữ) tạm ẩn và chưa áp dụng.
          </p>
        )}
        {page.mode === 'loose' && page.total > 0 && (
          <p className="notice" role="status">
            Không có tài liệu nào khớp đúng từ bạn gõ. Dưới đây là các kết quả gần giống.
          </p>
        )}
        {page.total === 0 && (
          <p>
            Không tìm thấy tài liệu nào. Hãy thử ít từ hơn hoặc kiểm tra lại chính tả
            {filtered ? <>, hoặc <a href={`/vi/tim-kiem?q=${encodeURIComponent(query.get('q') ?? '')}`}>bỏ hết bộ lọc</a></> : null}.
          </p>
        )}
        <ul className="result-list">
          {page.results.map((result) => <Result key={result.id} result={result} q={query.get('q') ?? ''} />)}
        </ul>
        {pages > 1 && (
          <nav className="pages" aria-label="Trang kết quả">
            {page.page > 1 && <a className="button" href={at(page.page - 1)} rel="prev">Trang trước</a>}
            <span>Trang {page.page} trên {pages}</span>
            {page.page < pages && <a className="button" href={at(page.page + 1)} rel="next">Trang sau</a>}
          </nav>
        )}
      </main>
      <AutoSubmit form={FORM} />
    </div>
  );
}

function Filters({ facets, query }: { facets: NonNullable<SearchPage['facets']>; query: URLSearchParams }) {
  const year = new Date().getFullYear();
  const groups: { name: string; legend: string; options: { key: string; label: string; count: number }[]; more?: string }[] = [
    { name: 'kind', legend: 'Loại tài liệu', options: facets.kinds.map(({ key, count }) => ({ key, count, label: KIND_GROUPS[key] ?? key })) },
    { name: 'unit', legend: 'Khoa', options: (facets.units ?? []).map(({ key, count, label }) => ({ key, count, label })) },
    { name: 'author', legend: 'Tác giả', options: facets.authors ?? [], more: '/vi/duyet-kho/tac-gia' },
    { name: 'subject', legend: 'Chủ đề', options: facets.subjects ?? [], more: '/vi/duyet-kho/chu-de' },
    { name: 'collection', legend: 'Bộ sưu tập', options: facets.collections ?? [], more: '/vi/bo-suu-tap' },
    {
      name: 'period',
      legend: 'Năm',
      options: facets.periods.map(({ key, count, from, to }) => ({
        key, count, label: from ? `${from}–${to ?? year}` : `Trước ${(to ?? year) + 1}`,
      })),
    },
    { name: 'lang', legend: 'Ngôn ngữ', options: facets.languages.map(({ key, count }) => ({ key, count, label: languageLabel(key) })) },
  ];
  return (
    <aside aria-label="Bộ lọc" key={query.toString()}>
      <label className="ready">
        <span>Chỉ hiện đọc được ngay</span>
        <input type="checkbox" role="switch" name="ready" value="1" form={FORM} defaultChecked={query.has('ready')} />
      </label>
      {/* Trên điện thoại bộ lọc thu gọn để kết quả hiện ngay; chạy được khi không có JavaScript. */}
      <label className="more">
        <input type="checkbox" className="visually-hidden" />
        <span>Bộ lọc</span>
      </label>
      {groups.map(({ name, legend, options, more }) => {
        const chosen = query.getAll(name);
        const shown = options.filter(({ key, count }) => count > 0 || chosen.includes(key));
        return shown.length > 0 && (
          <fieldset key={name}>
            <legend>{legend}</legend>
            {shown.map(({ key, count, label }) => (
              <label key={key}>
                <input type="checkbox" name={name} value={key} form={FORM} defaultChecked={chosen.includes(key)} />
                <span>{label}</span>
                <small>{count.toLocaleString('vi')}</small>
              </label>
            ))}
            {/* Nhóm đã đủ 20 mục thì còn nữa: danh sách đầy đủ nằm ở trang Duyệt kho. */}
            {more && options.length >= FACET_SIZE && <a className="facet-more" href={more}>Xem thêm</a>}
          </fieldset>
        );
      })}
      <noscript>
        <button type="submit" form={FORM} className="button">Áp dụng bộ lọc</button>
      </noscript>
    </aside>
  );
}

function Result({ result, q }: { result: SearchResult; q: string }) {
  const title = result.title.map(({ text }) => text).join('');
  const { copies, online } = result;
  const facts = [kindLabel(result.kind), result.publishedYear, result.language !== 'vi' && languageLabel(result.language)];
  return (
    <li>
      <Cover id={result.id} title={title} />
      <div className="result">
        <div className="muted">{facts.filter(Boolean).join(', ')}</div>
        <h2>
          <a href={documentPath(result.id, title)}><Marked segments={result.title} /></a>
        </h2>
        {result.authors.length > 0 && <div>{result.authors.join(', ')}</div>}
        {result.summary && <p className="muted"><Marked segments={result.summary} /></p>}
        {result.inText && (
          <p className="in-text">
            <a href={`/vi/doc/${result.inText.objectId}?trang=${result.inText.page}&tim=${encodeURIComponent(q)}`}>
              Khớp ở trang {result.inText.page}{result.inText.pages > 1 ? ` và ${result.inText.pages - 1} trang khác` : ''}
            </a>
            <span><Marked segments={result.inText.excerpt} /></span>
          </p>
        )}
        <div className="tags">
          {online && <span className={online === 'restricted' ? 'tag' : 'tag good'}>{ONLINE[online]}</span>}
          {copies.onShelf > 0 && <span className="tag shelf">Còn {copies.onShelf} bản trên kệ</span>}
          {copies.shelf && <span className="tag">Kệ {copies.shelf}</span>}
          {copies.total > 0 && copies.onShelf === 0 && <span className="tag">Bản in đang được mượn hết</span>}
        </div>
      </div>
    </li>
  );
}
