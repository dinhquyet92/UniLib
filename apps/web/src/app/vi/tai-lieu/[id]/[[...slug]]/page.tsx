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
import { citation, type Instance, instance } from '../../../../../lib/catalog';
import { documentPath, kindLabel, languageLabel } from '../../../../../lib/labels';
import { refusal, usage } from '../../../../../lib/reading';
import { readings } from '../../../../../lib/reading-api';
import { rightsOf } from '../../../../../lib/rights';

type Props = { params: Promise<{ id: string; slug?: string[] }> };

const SCHEMA_TYPE: Record<string, string> = {
  book: 'Book', textbook: 'Book', thesis: 'Thesis', article: 'ScholarlyArticle', journal: 'Periodical',
  dataset: 'Dataset', audio: 'AudioObject', video: 'VideoObject', map: 'Map',
  learning_object: 'LearningResource', learning_resource: 'LearningResource',
};
const ROLE: Record<string, string> = { advisor: 'Người hướng dẫn', editor: 'Chủ biên', translator: 'Người dịch', contributor: 'Cộng tác' };
const STATE = { on_shelf: 'Trên kệ', on_loan: 'Đang mượn', reserved: 'Đang giữ cho người khác', in_transit: 'Đang chuyển giữa các cơ sở' };
const date = new Intl.DateTimeFormat('vi', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' });

const authors = ({ contributors }: Instance) => contributors.filter(({ role }) => role === 'author').map(({ name }) => name);
const address = async (path: string) => `${process.env.ALLOW_HTTP === '1' ? 'http' : 'https'}://${await currentHost()}${path}`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const item = await instance((await params).id);
  if (!item) return {};
  const names = authors(item);
  const identifier = (scheme: string) => item.identifiers.find((one) => one.scheme === scheme)?.value;
  const [doi, isbn, issn] = [identifier('doi'), identifier('isbn'), identifier('issn')];
  const canonical = await address(documentPath(item.id, item.title));
  const pdf = await pdfUrlOf(item.id);
  return {
    title: item.title,
    description: item.abstract?.vi?.slice(0, 300),
    alternates: { canonical },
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
  const [{ id, slug }, query] = await Promise.all([params, searchParams]);
  const item = await instance(id);
  if (!item) notFound();
  const path = documentPath(item.id, item.title);
  // Nhan đề đổi thì địa chỉ cũ chuyển hướng vĩnh viễn, liên kết đã chia sẻ không hỏng.
  if (`/vi/tai-lieu/${id}${slug ? `/${slug.join('/')}` : ''}` !== path) permanentRedirect(path);

  const [online, cited, rights] = await Promise.all([readings(item.id), citation(item.id), rightsOf(item.id)]);
  const onShelf = item.copies.filter(({ state }) => state === 'on_shelf').length;
  const names = authors(item);
  const facts: [string, string | null][] = [
    ...item.contributors.filter(({ role }) => role !== 'author').map(({ name, role }): [string, string] => [ROLE[role] ?? role, name]),
    ['Khoa', item.orgUnit?.name.vi ?? null],
    ['Nhà xuất bản', item.publisher],
    ['Năm', item.publishedYear ? String(item.publishedYear) : null],
    ['Ngôn ngữ', languageLabel(item.language)],
    ['Chủ đề', item.subjects.join('; ') || null],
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
    ...(item.abstract?.vi && { abstract: item.abstract.vi }),
    ...(item.publisher && { publisher: { '@type': 'Organization', name: item.publisher } }),
    provider: { '@type': 'Library', name: (await brand()).libraryName.vi },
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
              <div className="muted">{[kindLabel(item.kind), item.publishedYear].filter(Boolean).join(', ')}</div>
              <h1>{item.title}</h1>
              {item.subtitle && <p className="subtitle">{item.subtitle}</p>}
              {names.length > 0 && (
                <p>
                  {names.map((name, i) => (
                    <span key={`${name}${i}`}>
                      {i > 0 && ', '}
                      <a href={`/vi/tim-kiem?q=${encodeURIComponent(name)}`}>{name}</a>
                    </span>
                  ))}
                </p>
              )}
              {item.abstract?.vi && <p className="abstract">{item.abstract.vi}</p>}
              <SaveToShelf instanceId={item.id} back={path} outcome={typeof query['tu-sach'] === 'string' ? query['tu-sach'] : undefined} />
            </div>
          </div>
        </section>
        <div className="wide document-body">
          <div>
            <section>
              <h2>Các cách đọc</h2>
              {online.map((reading) => {
                const { tag, help, login } = refusal(reading);
                const status = reading.copies ? usage(reading.copies) : reading.download ? 'Đọc và tải về được' : 'Đọc trên cổng';
                return (
                  <div className="way" key={reading.id}>
                    <div>
                      <strong>{reading.label}</strong>
                      <span className="muted">{reading.allow ? status : help}</span>
                    </div>
                    {reading.allow ? (
                      <a className="button primary" href={`/vi/doc/${reading.id}`} aria-label={`Đọc online: ${reading.label}`}>Đọc online</a>
                    ) : login ? (
                      <a className="button" href={`/api/auth/login?ve=${encodeURIComponent(`/vi/doc/${reading.id}`)}`}>Đăng nhập để đọc</a>
                    ) : (
                      <span className="tag">{tag}</span>
                    )}
                  </div>
                );
              })}
              {item.copies.length > 0 && (
                <div className="way">
                  <div>
                    <strong>Bản in</strong>
                    <span className="muted">Mượn tại quầy thư viện.</span>
                  </div>
                  <span className={onShelf ? 'tag shelf' : 'tag'}>{onShelf ? `Còn ${onShelf} bản trên kệ` : 'Đang được mượn hết'}</span>
                  <HoldButton instanceId={item.id} back={path} outcome={typeof query['ket-qua'] === 'string' ? query['ket-qua'] : undefined} />
                </div>
              )}
              {online.length + item.copies.length === 0 && <p>Thư viện hiện chưa có bản in hay bản đọc online của tài liệu này.</p>}
            </section>
            {rights && <LicenceBlock rights={rights} language={item.language} />}
            <CopyRequestBlock instanceId={item.id} back={path} outcome={typeof query['ban-sao'] === 'string' ? query['ban-sao'] : undefined} />
            {item.copies.length > 0 && (
              <section>
                <h2>Bản in</h2>
                <div className="scroll" tabIndex={0} role="region" aria-label="Danh sách bản in">
                  <table>
                    <thead>
                      <tr><th scope="col">Mã vạch</th><th scope="col">Cơ sở</th><th scope="col">Vị trí</th><th scope="col">Tình trạng</th></tr>
                    </thead>
                    <tbody>
                      {item.copies.map((copy) => (
                        <tr key={copy.barcode}>
                          <th scope="row">{copy.barcode}</th>
                          <td>{copy.library.vi}</td>
                          <td>{[copy.shelf && `Kệ ${copy.shelf}`, copy.callNumber].filter(Boolean).join(', ') || 'Hỏi quầy'}</td>
                          <td>{copy.dueAt ? `Hẹn trả ${date.format(new Date(copy.dueAt))}` : STATE[copy.state]}{copy.loanType === 'reference' && ', chỉ đọc tại chỗ'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
          <aside>
            <h2>Thông tin</h2>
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
