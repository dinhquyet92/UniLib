import type { Metadata } from 'next';
import { AutoSubmit } from '../../../components/auto-submit';
import { Cover } from '../../../components/cover';
import { Marked } from '../../../components/marked';
import { SearchBox } from '../../../components/search-box';
import { search, type SearchPage, type SearchResult } from '../../../lib/catalog';
import { DEFAULT_LANG, dict, isLang, type Lang, locale } from '../../../i18n';
import { documentPath, kindGroupLabel, kindLabel, languageLabel, onlineLabel } from '../../../lib/labels';

const FACET_SIZE = 20; // khớp FACET_SIZE ở API (discovery/query.ts)
type Params = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ lang: string }>; searchParams: Params };
const FORM = 'tim-kiem';

async function read(searchParams: Params): Promise<URLSearchParams> {
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const name of ['q', 'kind', 'unit', 'author', 'subject', 'collection', 'period', 'lang', 'ready', 'sort', 'page']) {
    for (const value of [raw[name] ?? []].flat()) if (value) query.append(name, value);
  }
  return query;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { lang: raw } = await params;
  const lang = isLang(raw) ? raw : DEFAULT_LANG; // [lang]/layout.tsx đã chặn ngôn ngữ lạ
  const t = dict(lang).results;
  const q = (await read(searchParams)).get('q');
  // Tổ hợp bộ lọc sinh ra vô số địa chỉ trùng nội dung, nên không cho máy tìm kiếm lập chỉ mục.
  return { title: q ? t.titleFor(q) : t.title, robots: { index: false, follow: true } };
}

export default async function SearchResults({ params, searchParams }: Props) {
  const { lang: raw } = await params;
  const lang = isLang(raw) ? raw : DEFAULT_LANG;
  const t = dict(lang).results;
  const query = await read(searchParams);
  const found = await search(query);
  const page = typeof found === 'string' ? null : found;
  return (
    <>
      <section className="band">
        <div className="wide">
          <SearchBox defaultValue={query.get('q') ?? ''} id={FORM} lang={lang} />
          {page?.accented && (
            <p>
              {t.accented}: <strong>{page.accented}</strong>
            </p>
          )}
        </div>
      </section>
      {page ? <Results page={page} query={query} lang={lang} /> : (
        <main className="wide">
          <h1>{found === 'invalid' ? t.invalid : t.down}</h1>
          <p>{found === 'invalid' ? t.invalidHelp : t.downHelp}</p>
        </main>
      )}
    </>
  );
}

function Results({ page, query, lang }: { page: SearchPage; query: URLSearchParams; lang: Lang }) {
  const t = dict(lang).results;
  const number = new Intl.NumberFormat(locale(lang));
  const filtered = ['kind', 'unit', 'author', 'subject', 'collection', 'period', 'lang', 'ready'].some((name) => query.has(name));
  const pages = Math.min(50, Math.ceil(page.total / page.pageSize));
  const at = (number: number) => {
    const next = new URLSearchParams(query);
    next.set('page', String(number));
    return `/${lang}/tim-kiem?${next}`;
  };
  return (
    <div className="wide results">
      {page.facets && <Filters facets={page.facets} query={query} lang={lang} />}
      <main>
        <div className="results-head">
          <h1>{t.count(number.format(page.total))}</h1>
          {page.facets && (
            <label className="sort">
              {t.sort}
              <select name="sort" form={FORM} defaultValue={query.get('sort') ?? 'relevance'} key={query.get('sort')}>
                <option value="relevance">{t.relevance}</option>
                <option value="newest">{t.newest}</option>
              </select>
            </label>
          )}
        </div>
        {page.mode === 'simple' && (
          <p className="notice" role="status">
            {t.simple}
          </p>
        )}
        {page.mode === 'loose' && page.total > 0 && (
          <p className="notice" role="status">
            {t.loose}
          </p>
        )}
        {page.total === 0 && (
          <p>
            {t.none}
            {filtered ? <>{t.orClear} <a href={`/${lang}/tim-kiem?q=${encodeURIComponent(query.get('q') ?? '')}`}>{t.clear}</a></> : null}.
          </p>
        )}
        <ul className="result-list">
          {page.results.map((result) => <Result key={result.id} result={result} q={query.get('q') ?? ''} lang={lang} />)}
        </ul>
        {pages > 1 && (
          <nav className="pages" aria-label={t.pages}>
            {page.page > 1 && <a className="button" href={at(page.page - 1)} rel="prev">{t.prev}</a>}
            <span>{t.pageOf(page.page, pages)}</span>
            {page.page < pages && <a className="button" href={at(page.page + 1)} rel="next">{t.next}</a>}
          </nav>
        )}
      </main>
      <AutoSubmit form={FORM} />
    </div>
  );
}

function Filters({ facets, query, lang }: { facets: NonNullable<SearchPage['facets']>; query: URLSearchParams; lang: Lang }) {
  const t = dict(lang).results;
  const number = new Intl.NumberFormat(locale(lang));
  const year = new Date().getFullYear();
  const groups: { name: string; legend: string; options: { key: string; label: string; count: number }[]; more?: string }[] = [
    { name: 'kind', legend: t.legend.kind, options: facets.kinds.map(({ key, count }) => ({ key, count, label: kindGroupLabel(key, lang) })) },
    { name: 'unit', legend: t.legend.unit, options: (facets.units ?? []).map(({ key, count, label }) => ({ key, count, label })) },
    { name: 'author', legend: t.legend.author, options: facets.authors ?? [], more: '/vi/duyet-kho/tac-gia' },
    { name: 'subject', legend: t.legend.subject, options: facets.subjects ?? [], more: '/vi/duyet-kho/chu-de' },
    { name: 'collection', legend: t.legend.collection, options: facets.collections ?? [], more: '/vi/bo-suu-tap' },
    {
      name: 'period',
      legend: t.legend.period,
      options: facets.periods.map(({ key, count, from, to }) => ({
        key, count, label: from ? `${from}–${to ?? year}` : t.before((to ?? year) + 1),
      })),
    },
    { name: 'lang', legend: t.legend.lang, options: facets.languages.map(({ key, count }) => ({ key, count, label: languageLabel(key, lang) })) },
  ];
  return (
    <aside aria-label={t.filters} key={query.toString()}>
      <label className="ready">
        <span>{t.readyNow}</span>
        <input type="checkbox" role="switch" name="ready" value="1" form={FORM} defaultChecked={query.has('ready')} />
      </label>
      {/* Trên điện thoại bộ lọc thu gọn để kết quả hiện ngay; chạy được khi không có JavaScript. */}
      <label className="more">
        <input type="checkbox" className="visually-hidden" />
        <span>{t.filters}</span>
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
                <small>{number.format(count)}</small>
              </label>
            ))}
            {/* Nhóm đã đủ 20 mục thì còn nữa: danh sách đầy đủ nằm ở trang Duyệt kho. */}
            {more && options.length >= FACET_SIZE && <a className="facet-more" href={more}>{t.more}</a>}
          </fieldset>
        );
      })}
      <noscript>
        <button type="submit" form={FORM} className="button">{t.apply}</button>
      </noscript>
    </aside>
  );
}

function Result({ result, q, lang }: { result: SearchResult; q: string; lang: Lang }) {
  const t = dict(lang).results;
  const title = result.title.map(({ text }) => text).join('');
  const { copies, online } = result;
  const facts = [kindLabel(result.kind, lang), result.publishedYear, result.language !== lang && languageLabel(result.language, lang)];
  return (
    <li>
      <Cover id={result.id} title={title} />
      <div className="result">
        <div className="muted">{facts.filter(Boolean).join(', ')}</div>
        <h2>
          <a href={documentPath(result.id, title, lang)}><Marked segments={result.title} /></a>
        </h2>
        {result.authors.length > 0 && <div>{result.authors.join(', ')}</div>}
        {result.summary && <p className="muted"><Marked segments={result.summary} /></p>}
        {result.inText && (
          <p className="in-text">
            <a href={`/vi/doc/${result.inText.objectId}?trang=${result.inText.page}&tim=${encodeURIComponent(q)}`}>
              {t.matchAt(result.inText.page, result.inText.pages - 1)}
            </a>
            <span><Marked segments={result.inText.excerpt} /></span>
          </p>
        )}
        <div className="tags">
          {online && <span className={online === 'restricted' ? 'tag' : 'tag good'}>{onlineLabel(online, lang)}</span>}
          {copies.onShelf > 0 && <span className="tag shelf">{t.onShelf(copies.onShelf)}</span>}
          {copies.shelf && <span className="tag">{t.shelf(copies.shelf)}</span>}
          {copies.total > 0 && copies.onShelf === 0 && <span className="tag">{t.allOut}</span>}
        </div>
      </div>
    </li>
  );
}
