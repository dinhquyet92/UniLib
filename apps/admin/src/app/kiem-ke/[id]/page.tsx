import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import styles from '../../../features/kiem-ke/kiem-ke.module.css';
import { Scanner } from '../../../features/kiem-ke/scanner';
import { INVENTORY_CLERK, type Kind, KINDS, type SessionView } from '../../../features/kiem-ke/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Đợt kiểm kê' };

export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) notFound();
  const { user, token } = await requireRole(INVENTORY_CLERK, `/kiem-ke/${id}`);
  const view = await callApi<SessionView>(await currentHost(), `/v1/inventory/sessions/${id}`, { token }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  const { session: { name, library, shelfPrefix, startedAt, closedAt }, progress, recent, counts, findings } = view;
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return (
    <Shell user={user} at="/kiem-ke">
      <p className="back"><Link href="/kiem-ke">← Các đợt kiểm kê</Link></p>
      <div className="head"><h1>{name}</h1></div>
      <p className="muted lead">
        {library.vi}{shelfPrefix && `, kệ bắt đầu bằng ${shelfPrefix}`}. Mở {when(startedAt)}{closedAt && `, chốt ${when(closedAt)}`}.
      </p>
      <ul className={styles.stats}>
        <li><strong>{progress.found.toLocaleString('vi')} / {progress.expected.toLocaleString('vi')}</strong>Cuốn đã thấy trên số đáng lẽ có</li>
        <li><strong>{progress.scanned.toLocaleString('vi')}</strong>Mã đã quét</li>
        {closedAt && <li><strong>{total.toLocaleString('vi')}</strong>Chênh lệch</li>}
      </ul>
      {!closedAt ? <Scanner sessionId={id} recent={recent} /> : (
        <section className="panel" aria-labelledby="chenh-lech">
          <h2 id="chenh-lech">Chênh lệch</h2>
          {total === 0 ? <p className="empty">Không có chênh lệch nào.</p> : (
            <>
              <ul>{(Object.keys(counts) as Kind[]).map((kind) => <li key={kind}>{KINDS[kind][0]}: {counts[kind]!.toLocaleString('vi')}. {KINDS[kind][1]}.</li>)}</ul>
              <p><a className="button" href={`/api/kiem-ke/${id}/export`}>Tải tệp CSV</a></p>
              <ul className="records">
                {findings.map((row) => (
                  <li key={`${row.kind}-${row.code}`}>
                    <div>
                      <h3>{row.title ?? 'Không rõ nhan đề'}</h3>
                      <p>
                        {row.code}{row.callNumber && ` · ${row.callNumber}`}
                        {row.expectedShelf && ` · đúng kệ ${row.expectedShelf}`}{row.foundShelf && ` · thấy ở ${row.foundShelf}`}
                      </p>
                    </div>
                    <div className="record-side"><span className="tag staff">{KINDS[row.kind][0]}</span></div>
                  </li>
                ))}
              </ul>
              {total > findings.length && <p className="muted">Hiện {findings.length.toLocaleString('vi')} dòng đầu. Tải tệp CSV để xem đủ.</p>}
            </>
          )}
        </section>
      )}
    </Shell>
  );
}
