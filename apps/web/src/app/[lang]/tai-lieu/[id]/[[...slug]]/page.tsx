import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { Cite } from '../../../../../components/cite';
import { Cover } from '../../../../../components/cover';
import { HoldButton } from '../../../../../components/hold-button';
import { LicenceBlock } from '../../../../../components/licence-block';
import { pdfUrlOf } from '../../../../../features/seo/pdf';
import { CopyRequestBlock } from '../../../../../features/copy-request/request-block';
import { SaveToShelf } from '../../../../../features/ghi-chu/save-button';
import { currentHost } from '../../../../../lib/auth';
import { brand } from '../../../../../lib/brand';
import { dict, isLang, type Lang, locale, pick } from '../../../../../i18n';
import { citation, type Instance, instance } from '../../../../../lib/catalog';
import { documentPath, kindLabel, languageLabel } from '../../../../../lib/labels';
import { refusal, usage } from '../../../../../lib/reading';
import { readings } from '../../../../../lib/reading-api';
import { rightsOf } from '../../../../../lib/rights';

type Props = { params: Promise<{ lang: string; id: string; slug?: string[] }> };

const SCHEMA_TYPE: Record<string, string> = {
  book: 'Book', textbook: 'Book', thesis: 'Thesis', article: 'ScholarlyArticle', journal: 'Periodical',
  dataset: 'Dataset', audio: 'AudioObject', video: 'VideoObject', map: 'Map',
  learning_object: 'LearningResource', learning_resource: 'LearningResource',
};
const dates: Partial<Record<Lang, Intl.DateTimeFormat>> = {};
const formatDate = (lang: Lang, value: Date) =>
  (dates[lang] ??= new Intl.DateTimeFormat(locale(lang), { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' })).format(value);

const authors = ({ contributors }: Instance) => contributors.filter(({ role }) => role === 'author').map(({ name }) => name);
const address = async (path: string) => `${process.env.ALLOW_HTTP === '1' ? 'http' : 'https'}://${await currentHost()}${path}`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lang, id } = await params;
  if (!isLang(lang)) return {};
  const item = await instance(id);
  if (!item) return {};
  const names = authors(item);
  const identifier = (scheme: string) => item.identifiers.find((one) => one.scheme === scheme)?.value;
  const [doi, isbn, issn] = [identifier('doi'), identifier('isbn'), identifier('issn')];
  const canonical = await address(documentPath(item.id, item.title));
  const pdf = await pdfUrlOf(item.id);
  return {
    title: item.title,
    description: pick(item.abstract, lang)?.slice(0, 300),
    alternates: {
      canonical: await address(documentPath(item.id, item.title, lang)),
      languages: { vi: await address(documentPath(item.id, item.title, 'vi')), en: await address(documentPath(item.id, item.title, 'en')) },
    },
    // Google Scholar đọc các thẻ này (Highwire). citation_pdf_url chỉ khi PDF mở cho mọi người; trang vẫn có tóm tắt cho các trường hợp còn lại.
    other: {
      citation_title: item.title,
      citation_author: names,
      ...(item.publishedYear && { citation_publication_date: String(item.publishedYear) }),
      ...(item.publisher && { citation_publisher: item.publisher }),
      citation_language: item.language,
      citation_abstract_html_url: canonical,
      ...(doi && { citation_doi: doi }),
      ...(item.subjects.length > 0 && { citation_keywords: item.subjects.join('; ') }),
      ...(isbn && { citation_isbn: isbn }),
      ...(issn && { citation_issn: issn }),
      ...(item.kind === 'thesis' && { citation_dissertation_institution: (await brand()).schoolName.vi }),
      ...(pdf && { citation_pdf_url: pdf }),
    },
  };
}

export default async function DocumentPage({ params, searchParams }: Props & { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ lang, id, slug }, query] = await Promise.all([params, searchParams]);
  if (!isLang(lang)) notFound();
  const t = dict(lang).doc;
  const item = await instance(id);
  if (!item) notFound();
  const path = documentPath(item.id, item.title, lang);
  // Nhan đề đổi thì địa chỉ cũ chuyển hướng vĩnh viễn, liên kết đã chia sẻ không hỏng.
  if (`/${lang}/tai-lieu/${id}${slug ? `/${slug.join('/')}` : ''}` !== path) permanentRedirect(path);

  const [online, cited, rights] = await Promise.all([readings(item.id), citation(item.id), rightsOf(item.id)]);
  const onShelf = item.copies.filter(({ state }) => state === 'on_shelf').length;
  const names = authors(item);
  const facts: [string, string | null][] = [
    ...item.contributors.filter(({ role }) => role !== 'author').map(({ name, role }): [string, string] => [t.roles[role] ?? role, name]),
    [t.unit, pick(item.orgUnit?.name, lang) ?? null],
    [t.publisher, item.publisher],
    [t.year, item.publishedYear ? String(item.publishedYear) : null],
    [t.language, languageLabel(item.language, lang)],
    [t.subjects, item.subjects.join('; ') || null],
    ...item.identifiers.map(({ scheme, value }): [string, string] => [scheme === 'handle' ? 'Handle' : scheme.toUpperCase(), value]),
  ];
  const data = {
    '@context': 'https://schema.org',
    '@type': SCHEMA_TYPE[item.kind] ?? 'CreativeWork',
    name: item.title,
    url: await address(path),
    inLanguage: item.language,
    author: names.map((name) => ({ '@type': 'Person', name })),
    ...(item.publishedYear && { datePublished: String(item.publishedYear) }),
    ...(pick(item.abstract, lang) && { abstract: pick(item.abstract, lang) }),
    ...(item.publisher && { publisher: { '@type': 'Organization', name: item.publisher } }),
    provider: { '@type': 'Library', name: pick((await brand()).libraryName, lang) },
  };
  return (
    <>
      {/* Thay "<" để nội dung biên mục không đóng được thẻ script. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replaceAll('<', '\\u003c') }} />
      <main>
        <section className="document-head">
          <div className="wide">
            <Cover id={item.id} title={item.title} large />
            <div>
              <div className="muted">{[kindLabel(item.kind, lang), item.publishedYear].filter(Boolean).join(', ')}</div>
              <h1>{item.title}</h1>
              {item.subtitle && <p className="subtitle">{item.subtitle}</p>}
              {names.length > 0 && (
                <p>
                  {names.map((name, i) => (
                    <span key={`${name}${i}`}>
                      {i > 0 && ', '}
                      <a href={`/${lang}/tim-kiem?q=${encodeURIComponent(name)}`}>{name}</a>
                    </span>
                  ))}
                </p>
              )}
              {pick(item.abstract, lang) && <p className="abstract">{pick(item.abstract, lang)}</p>}
              <SaveToShelf instanceId={item.id} back={path} outcome={typeof query['tu-sach'] === 'string' ? query['tu-sach'] : undefined} />
            </div>
          </div>
        </section>
        <div className="wide document-body">
          <div>
            <section>
              <h2>{t.waysToRead}</h2>
              {online.map((reading) => {
                const { tag, help, login } = refusal(reading, lang);
                const status = reading.copies ? usage(reading.copies, lang) : reading.download ? t.readAndDownload : t.readOnPortal;
                return (
                  <div className="way" key={reading.id}>
                    <div>
                      <strong>{reading.label}</strong>
                      <span className="muted">{reading.allow ? status : help}</span>
                    </div>
                    {reading.allow ? (
                      <a className="button primary" href={`/vi/doc/${reading.id}`} aria-label={t.readOnlineLabel(reading.label)}>{t.readOnline}</a>
                    ) : login ? (
                      <a className="button" href={`/api/auth/login?ve=${encodeURIComponent(`/vi/doc/${reading.id}`)}`}>{t.signInToRead}</a>
                    ) : (
                      <span className="tag">{tag}</span>
                    )}
                  </div>
                );
              })}
              {item.copies.length > 0 && (
                <div className="way">
                  <div>
                    <strong>{t.print}</strong>
                    <span className="muted">{t.printHint}</span>
                  </div>
                  <span className={onShelf ? 'tag shelf' : 'tag'}>{onShelf ? dict(lang).results.onShelf(onShelf) : t.allOut}</span>
                  <HoldButton instanceId={item.id} back={path} outcome={typeof query['ket-qua'] === 'string' ? query['ket-qua'] : undefined} />
                </div>
              )}
              {online.length + item.copies.length === 0 && <p>{t.nothing}</p>}
            </section>
            {rights && <LicenceBlock rights={rights} language={item.language} />}
            <CopyRequestBlock instanceId={item.id} back={path} outcome={typeof query['ban-sao'] === 'string' ? query['ban-sao'] : undefined} />
            {item.copies.length > 0 && (
              <section>
                <h2>{t.print}</h2>
                <div className="scroll" tabIndex={0} role="region" aria-label={t.copiesList}>
                  <table>
                    <thead>
                      <tr><th scope="col">{t.barcode}</th><th scope="col">{t.branch}</th><th scope="col">{t.place}</th><th scope="col">{t.status}</th></tr>
                    </thead>
                    <tbody>
                      {item.copies.map((copy) => (
                        <tr key={copy.barcode}>
                          <th scope="row">{copy.barcode}</th>
                          <td>{pick(copy.library, lang)}</td>
                          <td>{[copy.shelf && dict(lang).results.shelf(copy.shelf), copy.callNumber].filter(Boolean).join(', ') || t.askDesk}</td>
                          <td>{copy.dueAt ? t.dueOn(formatDate(lang, new Date(copy.dueAt))) : t.states[copy.state]}{copy.loanType === 'reference' && t.refOnly}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
          <aside>
            <h2>{t.info}</h2>
            <dl>
              {facts.map(([name, value], i) => value && <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}
            </dl>
            {cited && <Cite id={item.id} apa={cited.apa} />}
          </aside>
        </div>
      </main>
    </>
  );
}
