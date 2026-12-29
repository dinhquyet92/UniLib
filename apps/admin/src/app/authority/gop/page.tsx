import { EmptyState, ListPage, PageHead, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import styles from '../../../features/authority/authority.module.css';
import { MergeFlow, MergeSteps, PickPair, UndoMerge } from '../../../features/authority/merge';
import { type Authority, AUTHORITY_MANAGER, count, type Group, type Kind, KIND_LABELS, type Merge } from '../../../features/authority/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Gộp tên trùng' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PATH = '/authority/gop';
const CRUMBS = [{ label: 'Tên tác giả, đề mục', href: '/authority' }, { label: 'Gộp tên trùng' }];
const VIEWS: [string, string][] = [['', 'Nghi trùng'], ['chon-tay', 'Chọn tay'], ['da-gop', 'Đã gộp']];

export default async function MergePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const [from, into] = [one('tu'), one('vao')].map((id) => (UUID.test(id) ? id : ''));
  const kind = (Object.hasOwn(KIND_LABELS, one('loai')) ? one('loai') : 'subject') as Kind;
  const page = /^[1-9]\d{0,2}$/.test(one('trang')) ? Number(one('trang')) : 1;
  const view = from ? 'chon-tay' : VIEWS.some(([value]) => value === one('xem')) ? one('xem') : '';
  const back = new URLSearchParams(Object.entries({ xem: from ? '' : view, tu: from, vao: into, loai: one('loai') && kind }).filter(([, value]) => value) as [string, string][]);
  const { user, token } = await requireRole(AUTHORITY_MANAGER, `${PATH}${back.size ? `?${back}` : ''}`);
  const host = await currentHost();
  const get = <T,>(path: string) => callApi<T>(host, `/v1/authority/${path}`, { token });

  if (from && into) {
    return (
      <Shell user={user} at={PATH}>
        <div className="ul-page">
          <PageHead title="Gộp tên trùng" crumbs={CRUMBS} />
          <MergeFlow key={`${from}${into}`} fromId={from} intoId={into} />
        </div>
      </Shell>
    );
  }
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Gộp tên trùng" crumbs={CRUMBS}
        lead="Đưa mọi tài liệu của một tên về tên đúng. Luôn có bước xem trước, và hoàn tác được trong 30 ngày."
        tabs={<Tabs label="Xem" items={VIEWS.map(([value, label]) => ({ label, href: value ? `${PATH}?xem=${value}` : PATH, current: value === view }))} />}
      >
        {view === 'da-gop' ? <Done page={page} data={await get<{ merges: Merge[]; more: boolean }>(`merges?page=${page}`)} />
          : view === 'chon-tay' ? <><MergeSteps at={0} /><PickPair {...await start(from ?? '', kind, get)} /></>
          : <Suspects kind={kind} data={await get<{ groups: Group[]; more: boolean }>(`duplicates?kind=${kind}`)} />}
      </ListPage>
    </Shell>
  );
}

/** Đến từ trang chi tiết: tên sẽ mất đã chọn sẵn. Tên không còn thì chọn lại từ đầu. */
async function start(from: string, kind: Kind, get: <T>(path: string) => Promise<T>) {
  if (!from) return { kind, from: null };
  try {
    const { id, label, kind: own } = await get<Authority>(from);
    return { kind: own, from: { id, label } };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { kind, from: null };
    throw error;
  }
}

function Suspects({ kind, data: { groups, more } }: { kind: Kind; data: { groups: Group[]; more: boolean } }) {
  return (
    <>
      <ul className="filters" aria-label="Lọc theo loại">
        {(Object.entries(KIND_LABELS) as [Kind, string][]).map(([value, label]) => (
          <li key={value}><a href={`${PATH}?loai=${value}`} aria-current={value === kind ? 'true' : undefined}>{label}</a></li>
        ))}
      </ul>
      {kind === 'person' && groups.length > 0 && <p className="notice">Trùng tên chưa chắc cùng một người. Hãy xem tài liệu của từng tên trước khi gộp.</p>}
      {groups.length === 0 ? (
        <EmptyState title="Không thấy tên nào nghi trùng" action={<a className="button" href={`${PATH}?xem=chon-tay`}>Chọn tay hai tên</a>}>
          Chỉ dò những tên giống hệt khi bỏ dấu, dấu câu và chữ hoa. Tên viết khác hẳn thì chọn tay.
        </EmptyState>
      ) : groups.map(({ key, authorities }) => {
        const byUse = [...authorities].sort((x, y) => y.records - x.records);
        const options = byUse.map(({ id, label, records }) => <option key={id} value={id}>{label} ({count(records)} tài liệu)</option>);
        return (
          <section key={key} className={styles.group} aria-label={`Nhóm ${byUse[0]!.label}`}>
            <ul>
              {byUse.map(({ id, label, uri, records }) => <li key={id}><a href={`/authority/${id}`}>{label}</a>: {count(records)} tài liệu{uri && ` · ${uri}`}</li>)}
            </ul>
            <form action={PATH}>
              <label><span>Tên sẽ mất</span><select name="tu" defaultValue={byUse.at(-1)!.id}>{options}</select></label>
              <label><span>Tên giữ lại</span><select name="vao" defaultValue={byUse[0]!.id}>{options}</select></label>
              <button type="submit">Xem trước</button>
            </form>
          </section>
        );
      })}
      {more && <p className="muted">Còn nhóm khác. Gộp xong các nhóm này sẽ hiện tiếp.</p>}
    </>
  );
}

function Done({ page, data: { merges, more } }: { page: number; data: { merges: Merge[]; more: boolean } }) {
  if (merges.length === 0) return <EmptyState title={page > 1 ? 'Hết danh sách' : 'Chưa gộp lần nào'} />;
  return (
    <>
      <ul className="records">
        {merges.map((merge) => (
          <li key={merge.id}>
            <div>
              <h2>“{merge.fromLabel}” vào {merge.intoLabel ? <a href={`/authority/${merge.intoId}`}>“{merge.intoLabel}”</a> : 'tên đã không còn'}</h2>
              <p>{KIND_LABELS[merge.kind]} · {count(merge.counts.instances)} tài liệu · {merge.mergedBy}, {when(merge.mergedAt)}</p>
              {merge.undoneAt && <p>Hoàn tác: {merge.undoneBy}, {when(merge.undoneAt)}</p>}
            </div>
            {merge.state === 'undone' || merge.undoable ? <UndoMerge id={merge.id} from={merge.fromLabel} into={merge.intoLabel ?? ''} undone={merge.state === 'undone'} />
              : <small className="muted">{merge.intoLabel ? 'Đã quá hạn hoàn tác' : 'Tên giữ lại đã được gộp tiếp hoặc bị xoá'}</small>}
          </li>
        ))}
      </ul>
      {(page > 1 || more) && (
        <nav className="row-buttons" aria-label="Phân trang">
          {page > 1 && <a className="button" href={`${PATH}?xem=da-gop&trang=${page - 1}`}>Trang trước</a>}
          {more && <a className="button" href={`${PATH}?xem=da-gop&trang=${page + 1}`}>Trang sau</a>}
        </nav>
      )}
    </>
  );
}
