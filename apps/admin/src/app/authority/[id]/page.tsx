import { DescriptionList, DetailPage, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import styles from '../../../features/authority/authority.module.css';
import { mayEdit, requireAuthority } from '../../../features/authority/access';
import { AuthorityEditor } from '../../../features/authority/editor';
import { Refs, RemoveAuthority } from '../../../features/authority/refs';
import { type Authority, AUTHORITY_MANAGER, count, KIND_LABELS } from '../../../features/authority/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, hasRole } from '../../../lib/auth';
import { type HistoryEntry, VISIBILITY, type Visibility, when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Tên chuẩn' };

interface Used { readonly records: { id: string; title: string; publishedYear: number | null; visibility: Visibility; names: string[] }[]; readonly more: boolean }
const ACTIONS: Record<string, string> = {
  'catalog.authority.create': 'tạo', 'catalog.authority.update': 'sửa', 'catalog.authority.link': 'nối tham chiếu', 'catalog.authority.unlink': 'bỏ tham chiếu',
  'catalog.authority.merge': 'gộp tên khác vào', 'catalog.authority.merge_undo': 'hoàn tác gộp',
};
const FIELDS: Record<string, string> = { label: 'tên chuẩn', variants: 'tên khác', uri: 'địa chỉ định danh', note: 'ghi chú', scopeNote: 'phạm vi dùng', personCode: 'người trong trường' };
const SOURCES: Record<string, string> = { local: 'Trường tự lập', marc: 'Tệp MARC', viaf: 'VIAF', lcsh: 'LCSH' };

export default async function AuthorityDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const { trang } = await searchParams;
  const page = typeof trang === 'string' && /^[1-9]\d{0,2}$/.test(trang) ? Number(trang) : 1;
  const { user, token } = await requireAuthority(`/authority/${id}`);
  const host = await currentHost();
  const get = <T,>(path: string) => callApi<T>(host, `/v1/authority/${id}${path}`, { token });
  let loaded: [Authority, Used, HistoryEntry[]];
  try {
    loaded = await Promise.all([get<Authority>(''), get<Used>(`/records?page=${page}`), get<HistoryEntry[]>('/history')]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const [authority, used, history] = loaded;
  const editable = mayEdit(user);
  const manager = hasRole(user, AUTHORITY_MANAGER);
  const cataloger = hasRole(user, 'cataloger');
  return (
    <Shell user={user} at="/authority">
      <DetailPage
        title={authority.label}
        crumbs={[{ label: 'Tên tác giả, đề mục', href: '/authority' }, { label: authority.label }]}
        status={<Tag>{KIND_LABELS[authority.kind]}</Tag>}
        actions={manager && (
          <>
            <a className="button" href={`/authority/gop?tu=${id}`}>Gộp vào tên khác</a>
            {authority.records === 0 && <RemoveAuthority id={id} label={authority.label} />}
          </>
        )}
        aside={(
          <>
            <DescriptionList items={[
              ['Tài liệu dùng', count(authority.records)], ['Nguồn', SOURCES[authority.source] ?? authority.source],
              ...(authority.sameAs.length ? [['Định danh khác', authority.sameAs.join(', ')] as const] : []),
            ]} />
            <Refs authority={authority} editable={editable} />
            <section>
              <h2 className={styles.head}>Lịch sử</h2>
              {history.length === 0 && <p className="muted">Chưa có thay đổi nào được ghi lại.</p>}
              <ol className="history">
                {history.map(({ at, by, action, detail }, i) => (
                  <li key={i}>
                    <p><strong>{by ?? 'Hệ thống'}</strong> {ACTIONS[action] ?? action} <span className="muted">{when(at)}</span></p>
                    <p className="muted">{describe(detail)}</p>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      >
        <AuthorityEditor key={authority.updatedAt ?? ''} authority={authority} editable={editable} />
        <section>
          <h2 className={styles.head}>Tài liệu dùng tên này</h2>
          {used.records.length === 0 ? <p className="muted">{page > 1 ? 'Hết danh sách.' : 'Chưa có tài liệu nào.'}</p> : (
            <ul className="records">
              {used.records.map((row) => (
                <li key={row.id}>
                  <div>
                    <h3>{cataloger ? <a href={`/bien-muc/${row.id}`}>{row.title}</a> : row.title}</h3>
                    {row.names.length > 0 && <p>Ghi trên tài liệu: {row.names.join('; ')}</p>}
                  </div>
                  <div className="record-side"><span className={`tag ${row.visibility}`}>{VISIBILITY[row.visibility]}</span>{row.publishedYear && <small>{row.publishedYear}</small>}</div>
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || used.more) && (
            <nav className="row-buttons" aria-label="Trang tài liệu">
              {page > 1 && <a className="button" href={`/authority/${id}?trang=${page - 1}`}>Trang trước</a>}
              {used.more && <a className="button" href={`/authority/${id}?trang=${page + 1}`}>Trang sau</a>}
            </nav>
          )}
        </section>
      </DetailPage>
    </Shell>
  );
}

function describe(detail: Record<string, unknown>): string {
  if (detail.changes) return `Đổi ${Object.keys(detail.changes).map((name) => FIELDS[name] ?? name).join(', ')}`;
  const from = detail.from as { label?: string } | undefined;
  return from?.label ? `“${from.label}”` : '';
}
