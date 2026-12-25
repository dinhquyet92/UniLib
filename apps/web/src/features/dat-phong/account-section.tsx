import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { myBookings, nameOf, OUTCOMES } from './rooms';
import './dat-phong.css';

export const order = 400;

export default async function MyBookings({ query }: AccountSectionProps) {
  const mine = await myBookings();
  if (!mine) return null;
  const code = query.phong;
  const outcome = typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code] : undefined;
  return (
    <section id="phong" aria-labelledby="phong-ten">
      <h2 id="phong-ten">Phòng đã đặt</h2>
      {outcome && <p className={code === 'huy' || code === 'dat' ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      {mine.bookings.length === 0 ? <p className="muted">Bạn chưa đặt phòng nào.</p> : (
        <ul className="my-list">
          {mine.bookings.map((booking) => {
            const at = new Intl.DateTimeFormat('vi-VN', { timeZone: booking.timezone, dateStyle: 'short', timeStyle: 'short' });
            const when = `${at.format(new Date(booking.startsAt))} đến ${at.format(new Date(booking.endsAt))}`;
            return (
              <li key={booking.id}>
                <div>
                  <strong>{booking.room}, {nameOf(booking.library)}</strong>
                  <span className="muted">{when}{booking.state === 'checked_in' && ' · đã nhận phòng'}</span>
                </div>
                {booking.state === 'booked' && (
                  <form action="/api/dat-phong" method="post">
                    <input type="hidden" name="viec" value="huy" />
                    <input type="hidden" name="id" value={booking.id} />
                    <button type="submit" className="button" aria-label={`Huỷ lượt đặt ${booking.room}, ${when}`}>Huỷ</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p><a className="button" href="/phong">Đặt phòng hoặc chỗ ngồi</a></p>
    </section>
  );
}
