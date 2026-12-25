'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { deskSend, when } from '../../lib/desk-client';
import { explain } from '../../lib/send';

export interface Override {
  id: string; state: 'pending' | 'approved' | 'rejected' | 'used'; blocks: string[]; reason: string; barcode: string; title: string;
  personName: string; personCode: string | null; requestedBy: string; requestedAt: string; decidedBy: string | null; expired: boolean; mine: boolean;
}

const STATE: Record<Override['state'], string> = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã từ chối', used: 'Đã cho mượn' };

/** Yêu cầu trong 24 giờ qua. Quản lý duyệt yêu cầu của người khác; thủ thư xem yêu cầu của mình. */
export function Overrides({ rows, manager }: { rows: Override[]; manager: boolean }) {
  const router = useRouter();
  const [problem, setProblem] = useState('');
  const decide = async (id: string, action: 'approve' | 'reject') => {
    const reply = await deskSend('POST', `overrides/${id}/${action}`);
    setProblem(reply.ok ? '' : explain(reply.problem));
    router.refresh();
  };
  return (
    <>
      <p className="hint">{manager ? 'Duyệt xong, thủ thư quét lại cuốn sách trong vòng 2 giờ để cho mượn.' : 'Khi quản lý duyệt xong, quét lại cuốn sách ở màn hình “Mượn sách” trong vòng 2 giờ.'}</p>
      <div className="row-buttons"><button type="button" onClick={() => router.refresh()}>Tải lại</button></div>
      {problem && <p className="error" role="alert">{problem}</p>}
      {rows.length === 0 ? <p className="empty">Không có yêu cầu nào trong 24 giờ qua.</p> : (
        <ul className="records" aria-label="Yêu cầu ghi đè">
          {rows.map((row) => (
            <li key={row.id}>
              <div>
                <strong>{row.personName}{row.personCode && ` (${row.personCode})`}: {row.title}</strong>
                <p>{row.blocks.join('. ')}</p>
                <p>Lý do: {row.reason}</p>
                <p className="muted">
                  Mã vạch {row.barcode} · {row.requestedBy} xin lúc {when(row.requestedAt)} · {row.expired ? 'Đã duyệt nhưng quá hạn dùng' : STATE[row.state]}
                  {row.decidedBy && row.state !== 'used' && ` bởi ${row.decidedBy}`}
                </p>
              </div>
              {manager && row.state === 'pending' && (
                <div className="row-buttons">
                  {row.mine ? <span className="muted">Chờ quản lý khác duyệt</span>
                    : <button type="button" className="main" onClick={() => decide(row.id, 'approve')} aria-label={`Duyệt cho ${row.personName} mượn ${row.title}`}>Duyệt</button>}
                  <button type="button" onClick={() => decide(row.id, 'reject')} aria-label={`Từ chối yêu cầu của ${row.personName} mượn ${row.title}`}>Từ chối</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
