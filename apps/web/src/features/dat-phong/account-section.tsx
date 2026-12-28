import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { area, locale } from '../../i18n';
import { datPhongTaiKhoan } from '../../i18n/areas/dat-phong-tai-khoan';
import { myBookings, nameOf } from './rooms';
import './dat-phong.css';

export const order = 400;

export default async function MyBookings({ query, lang }: AccountSectionProps) {
  const t = area(lang, datPhongTaiKhoan);
  const mine = await myBookings();
  if (!mine) return null;
  const code = query.phong;
  const outcome = typeof code === 'string' && Object.hasOwn(t.outcomes, code) ? t.outcomes[code] : undefined;
  return (
    <section id="phong" aria-labelledby="phong-ten">
      <h2 id="phong-ten">{t.title}</h2>
      {outcome && <p className={code === 'huy' || code === 'dat' ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      {mine.bookings.length === 0 ? <p className="muted">{t.none}</p> : (
        <ul className="my-list">
          {mine.bookings.map((booking) => {
            const at = new Intl.DateTimeFormat(locale(lang), { timeZone: booking.timezone, dateStyle: 'short', timeStyle: 'short' });
            const when = t.range(at.format(new Date(booking.startsAt)), at.format(new Date(booking.endsAt)));
            return (
              <li key={booking.id}>
                <div>
                  <strong>{booking.room}, {nameOf(booking.library)}</strong>
                  <span className="muted">{when}{booking.state === 'checked_in' && t.checkedIn}</span>
                </div>
                {booking.state === 'booked' && (
                  <form action="/api/dat-phong" method="post">
                    <input type="hidden" name="viec" value="huy" />
                    <input type="hidden" name="id" value={booking.id} />
                    <button type="submit" className="button" aria-label={t.cancelLabel(booking.room, when)}>{t.cancel}</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p><a className="button" href="/phong">{t.book}</a></p>
    </section>
  );
}
