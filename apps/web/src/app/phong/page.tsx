import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { nameOf, roomsOn } from '../../features/dat-phong/rooms';
import '../../features/dat-phong/dat-phong.css';
import { area } from '../../i18n';
import { datPhong } from '../../i18n/areas/dat-phong';
import { getLang } from '../../i18n/server';
import { me } from '../../lib/auth';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), datPhong).title };
}

export default async function RoomsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = await getLang();
  const t = area(lang, datPhong);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/phong');
  const query = await searchParams;
  const asked = typeof query.ngay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.ngay) ? query.ngay : '';
  // Ngày sai (như 31/02) thì API từ chối; hiện hôm nay.
  const data = user.kind === 'member' ? await roomsOn(asked).catch(() => roomsOn('')) : null;
  const code = query.phong;
  const outcome = typeof code === 'string' && Object.hasOwn(t.outcomes, code) ? t.outcomes[code] : undefined;
  return (
    <main className="wide">
      <h1>{t.heading}</h1>
      {outcome && <p className="notice" role="status">{outcome}</p>}
      {!data ? <p>{t.notOpen}</p> : (
        <>
          <form method="get" className="slot-form">
            <label>{t.date} <input type="date" name="ngay" defaultValue={data.date} required /></label>
            <button type="submit" className="button">{t.view}</button>
          </form>
          {data.rooms.length === 0 && <p className="muted">{t.noRooms}</p>}
          <ul className="rooms">
            {data.rooms.map((room) => (
              <li key={room.id}>
                <h3 id={`p-${room.id}`}>{room.name}</h3>
                <p className="muted">
                  {[nameOf(room.library, lang), t.seats(room.capacity), ...room.features].join(' · ')}. {t.openRange(room.openFrom, room.openTo, room.maxMinutes)}
                </p>
                <p>{room.busy.length === 0 ? t.nobody : t.busy(room.busy.map(({ from, to }) => `${from}–${to}`).join(', '))}</p>
                <form action="/api/dat-phong" method="post" className="slot-form" aria-labelledby={`p-${room.id}`}>
                  <input type="hidden" name="viec" value="dat" />
                  <input type="hidden" name="id" value={room.id} />
                  <input type="hidden" name="ngay" value={data.date} />
                  <label>{t.from} <input type="time" name="tu" step={900} min={room.openFrom} max={room.openTo} required /></label>
                  <label>{t.to} <input type="time" name="den" step={900} min={room.openFrom} max={room.openTo} required /></label>
                  <button type="submit" className="button primary">{t.book}</button>
                </form>
              </li>
            ))}
          </ul>
          <p><a href="/tai-khoan#phong">{t.mine}</a></p>
        </>
      )}
    </main>
  );
}
