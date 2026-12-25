import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Bookings } from '../../features/phong/bookings';
import styles from '../../features/phong/phong.module.css';
import { type Day, SPACE_MANAGER } from '../../features/phong/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Phòng đã đặt' };

export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ ngay?: string }> }) {
  const { user, token } = await requireRole(SPACE_MANAGER, '/phong');
  const { ngay } = await searchParams;
  const host = await currentHost();
  const of = (date: string) => callApi<Day>(host, `/v1/rooms/manage?date=${encodeURIComponent(date)}`, { token });
  const data = await of(ngay ?? '').catch(() => of('')); // ngày sai thì hiện hôm nay
  return (
    <Shell user={user} at="/phong">
      <div className="head"><h1>Phòng đã đặt</h1></div>
      <form method="get" className={styles.bar}>
        <label>Ngày <input type="date" name="ngay" defaultValue={data.date} /></label>
        <button type="submit">Xem</button>
      </form>
      <Bookings rooms={data.rooms} bookings={data.bookings} />
    </Shell>
  );
}
