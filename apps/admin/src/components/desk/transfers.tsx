'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { date, deskSend, nameOf, when } from '../../lib/desk-client';
import { explain } from '../../lib/send';

export interface Transfer {
  id: string; state: 'requested' | 'in_transit'; fromId: string; from: Record<string, string>; toId: string; to: Record<string, string>;
  barcode: string; title: string; forHold: boolean; requestedAt: string; shippedAt: string | null;
}
interface Result {
  hold?: { fullName: string; code: string | null; pickupUntil: string } | null;
  sendTo?: { library: Record<string, string>; fullName: string | null } | null;
}

/** Sách đi giữa các cơ sở, nhìn từ một cơ sở: cần gửi, đang tới (hai nhóm có nút bấm), rồi hai nhóm chỉ để theo dõi. */
export function Transfers({ libraryId, rows, manager }: { libraryId: string; rows: Transfer[]; manager: boolean }) {
  const router = useRouter();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const act = async (row: Transfer, action: 'ship' | 'receive' | 'cancel') => {
    const reply = await deskSend<Result>('POST', `transfers/${row.id}/${action}`);
    if (!reply.ok) setMessage({ ok: false, text: explain(reply.problem) });
    else {
      const { hold, sendTo } = reply.data;
      const done = { ship: 'Đã ghi gửi đi', receive: 'Đã ghi nhận', cancel: 'Đã huỷ điều chuyển' }[action];
      const then = hold ? `. Đặt riêng ra: giữ cho ${hold.fullName}${hold.code ? ` (${hold.code})` : ''} đến hết ${date(hold.pickupUntil)}`
        : sendTo ? `. Đặt riêng ra: gửi tiếp sang ${nameOf(sendTo.library)}` : '';
      setMessage({ ok: true, text: `${done}: ${row.title} (${row.barcode})${then}` });
    }
    router.refresh();
  };
  const groups = [
    { id: 'can-gui', title: 'Cần gửi đi', rows: rows.filter((r) => r.fromId === libraryId && r.state === 'requested'), action: 'ship' as const, label: 'Đã gửi' },
    { id: 'dang-toi', title: 'Đang tới', rows: rows.filter((r) => r.toId === libraryId && r.state === 'in_transit'), action: 'receive' as const, label: 'Đã nhận' },
    { id: 'cho-gui', title: 'Chờ cơ sở khác gửi', rows: rows.filter((r) => r.toId === libraryId && r.state === 'requested') },
    { id: 'da-gui', title: 'Đã gửi đi, chờ nơi nhận', rows: rows.filter((r) => r.fromId === libraryId && r.state === 'in_transit') },
  ];
  return (
    <>
      <div className="row-buttons"><button type="button" onClick={() => router.refresh()}>Tải lại</button></div>
      {message && <p role="status" className={message.ok ? 'good' : 'bad'}>{message.text}</p>}
      {rows.length === 0 && <p className="empty">Không có cuốn nào đang điều chuyển.</p>}
      {groups.filter((group) => group.rows.length > 0).map((group) => (
        <section key={group.id} className="panel" aria-labelledby={group.id}>
          <h2 id={group.id}>{group.title} ({group.rows.length})</h2>
          <ul className="records">
            {group.rows.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.title}</strong>
                  <p>Mã vạch {row.barcode} · {nameOf(row.from)} → {nameOf(row.to)} · {row.forHold ? 'cho người đặt trước' : 'trả về'}</p>
                  <p className="muted">{row.shippedAt ? `Gửi lúc ${when(row.shippedAt)}` : `Yêu cầu lúc ${when(row.requestedAt)}`}</p>
                </div>
                <div className="row-buttons">
                  {group.action && <button type="button" className="main" onClick={() => act(row, group.action)} aria-label={`${group.label} ${row.title}`}>{group.label}</button>}
                  {(group.action === 'ship' || (manager && row.state === 'in_transit')) && (
                    <button type="button" onClick={() => act(row, 'cancel')} aria-label={`Không tìm thấy ${row.title}`}>{row.state === 'requested' ? 'Không tìm thấy' : 'Thất lạc'}</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
