'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, sendTo } from '../../lib/send';
import { type Booking, type Room, STATES } from './types';
import styles from './phong.module.css';

/** Lượt đặt trong một ngày: ghi nhận nhận phòng, không đến, hoặc huỷ. */
export function Bookings({ rooms, bookings }: { rooms: Room[]; bookings: Booking[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const mark = async (id: string, state: Booking['state']) => {
    setBusy(true);
    setProblem('');
    const reply = await sendTo('phong', 'POST', `manage/bookings/${id}`, { state });
    setBusy(false);
    if (!reply.ok) setProblem(explain(reply.problem));
    router.refresh();
  };
  const roomName = new Map(rooms.map((room) => [room.id, room.name]));
  if (bookings.length === 0) return <p className="muted">Không có lượt đặt nào trong ngày này.</p>;
  return (
    <>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Lượt đặt trong ngày">
        <table>
          <thead><tr><th scope="col">Giờ</th><th scope="col">Phòng</th><th scope="col">Người đặt</th><th scope="col">Tình trạng</th><th scope="col">Việc</th></tr></thead>
          <tbody>
            {bookings.map((b) => {
              const who = `${b.personName}${b.personCode ? ` (${b.personCode})` : ''}`;
              return (
                <tr key={b.id} aria-label={`${b.from} ${roomName.get(b.roomId)} ${b.personName}`}>
                  <td>{b.from}–{b.to}</td>
                  <td>{roomName.get(b.roomId)}</td>
                  <td>{who}</td>
                  <td>{STATES[b.state]}</td>
                  <td>
                    <div className={styles.acts}>
                      {b.canCheckIn && <button type="button" disabled={busy} onClick={() => mark(b.id, 'checked_in')}>Nhận phòng</button>}
                      {b.canMiss && <button type="button" disabled={busy} onClick={() => mark(b.id, 'no_show')}>Không đến</button>}
                      {b.canCancel && <button type="button" disabled={busy} onClick={() => mark(b.id, 'cancelled')}>Huỷ lượt</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
