import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { nameOf, OUTCOMES, roomsOn } from '../../features/dat-phong/rooms';
import '../../features/dat-phong/dat-phong.css';
import { me } from '../../lib/auth';

export const metadata: Metadata = { title: 'Đặt phòng' };

export default async function RoomsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/phong');
  const query = await searchParams;
  const asked = typeof query.ngay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.ngay) ? query.ngay : '';
  // Ngày sai (như 31/02) thì API từ chối; hiện hôm nay.
  const data = user.kind === 'member' ? await roomsOn(asked).catch(() => roomsOn('')) : null;
  const code = query.phong;
  const outcome = typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code] : undefined;
  return (
    <main className="wide">
      <h1>Đặt phòng và chỗ ngồi</h1>
      {outcome && <p className="notice" role="status">{outcome}</p>}
      {!data ? <p>Thư viện chưa mở đặt phòng cho tài khoản này.</p> : (
        <>
          <form method="get" className="slot-form">
            <label>Ngày <input type="date" name="ngay" defaultValue={data.date} required /></label>
            <button type="submit" className="button">Xem</button>
          </form>
          {data.rooms.length === 0 && <p className="muted">Thư viện chưa khai phòng nào.</p>}
          <ul className="rooms">
            {data.rooms.map((room) => (
              <li key={room.id}>
                <h3 id={`p-${room.id}`}>{room.name}</h3>
                <p className="muted">
                  {[nameOf(room.library), `${room.capacity} chỗ`, ...room.features].join(' · ')}. Mở {room.openFrom} đến {room.openTo},
                  mỗi lượt tối đa {room.maxMinutes} phút.
                </p>
                <p>{room.busy.length === 0 ? 'Chưa có ai đặt.' : `Đã có người đặt: ${room.busy.map(({ from, to }) => `${from}–${to}`).join(', ')}.`}</p>
                <form action="/api/dat-phong" method="post" className="slot-form" aria-labelledby={`p-${room.id}`}>
                  <input type="hidden" name="viec" value="dat" />
                  <input type="hidden" name="id" value={room.id} />
                  <input type="hidden" name="ngay" value={data.date} />
                  <label>Từ <input type="time" name="tu" step={900} min={room.openFrom} max={room.openTo} required /></label>
                  <label>Đến <input type="time" name="den" step={900} min={room.openFrom} max={room.openTo} required /></label>
                  <button type="submit" className="button primary">Đặt</button>
                </form>
              </li>
            ))}
          </ul>
          <p><a href="/tai-khoan#phong">Xem các lượt bạn đã đặt</a></p>
        </>
      )}
    </main>
  );
}
