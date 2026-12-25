/** Sự kiện của module space (docs/dac-ta/phong-ghi-chu.md). Không có tên người hay tên phòng. */
interface Booking {
  personId: string;
  personCode: string | null;
  roomId: string;
  startsAt: string;
  endsAt: string;
}
export interface SpaceEvents {
  /** subject: bookings/<mã lượt đặt>. */
  'vn.edu.unilib.booking.created.v1': Booking;
  'vn.edu.unilib.booking.cancelled.v1': Booking & { by: 'member' | 'staff' };
}
