import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../components/shell';
import { OpenForm } from '../../features/kiem-ke/open-form';
import { INVENTORY_CLERK, type Library, type SessionRow } from '../../features/kiem-ke/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import { when } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Kiểm kê kho' };

export default async function InventoryPage() {
  const { user, token } = await requireRole(INVENTORY_CLERK, '/kiem-ke');
  const { libraries, sessions } = await callApi<{ libraries: Library[]; sessions: SessionRow[] }>(await currentHost(), '/v1/inventory/sessions', { token });
  return (
    <Shell user={user} at="/kiem-ke">
      <div className="head"><h1>Kiểm kê kho</h1></div>
      <p className="muted lead">Quét sách đang có trên kệ, rồi chốt để biết cuốn nào không thấy, cuốn nào sai chỗ. Kiểm kê chỉ báo, không tự đổi tình trạng sách.</p>
      {sessions.length === 0 ? <p className="empty">Chưa có đợt kiểm kê nào.</p> : (
        <ul className="records">
          {sessions.map(({ id, name, library, shelfPrefix, startedAt, closedAt, scanned, findings }) => (
            <li key={id}>
              <div>
                <h2><Link href={`/kiem-ke/${id}`}>{name}</Link></h2>
                <p>{library.vi}{shelfPrefix && `, kệ ${shelfPrefix}`} · mở {when(startedAt)}</p>
                <p>Đã quét {scanned.toLocaleString('vi')}{closedAt && `, ${findings.toLocaleString('vi')} chênh lệch`}</p>
              </div>
              <div className="record-side"><span className={closedAt ? 'tag' : 'tag public'}>{closedAt ? 'Đã chốt' : 'Đang quét'}</span></div>
            </li>
          ))}
        </ul>
      )}
      <OpenForm libraries={libraries} />
    </Shell>
  );
}
