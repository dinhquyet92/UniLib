import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

export interface Room {
  readonly id: string;
  readonly name: string;
  readonly library: Record<string, string>;
  readonly capacity: number;
  readonly features: string[];
  readonly openFrom: string;
  readonly openTo: string;
  readonly maxMinutes: number;
  readonly busy: { readonly from: string; readonly to: string }[];
}
export interface Booking {
  readonly id: string;
  readonly state: 'booked' | 'checked_in';
  readonly room: string;
  readonly library: Record<string, string>;
  readonly timezone: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

/** null: chưa đăng nhập, không phải bạn đọc của trường, hoặc trường chưa mở đặt phòng. */
async function ofMember<T extends { enabled: boolean }>(path: string): Promise<T | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    const reply = await callApi<T>(await currentHost(), path, { token });
    return reply.enabled ? reply : null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}
export const roomsOn = (date: string) =>
  ofMember<{ enabled: boolean; date: string; rooms: Room[] }>(`/v1/rooms?date=${encodeURIComponent(date)}`);
export const myBookings = () => ofMember<{ enabled: boolean; bookings: Booking[] }>('/v1/rooms/mine');

export const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

/** Lời báo sau khi gửi biểu mẫu. Chỉ nhận mã có trong bảng này. */
export const OUTCOMES: Record<string, string> = {
  dat: 'Đã đặt chỗ.',
  huy: 'Đã huỷ lượt đặt.',
  trung: 'Chưa đặt được: giờ này đã có người đặt, hoặc bạn đã đủ số lượt, hay trùng giờ với lượt khác của bạn.',
  gio: 'Chưa đặt được: giờ phải tròn 15 phút, trong giờ mở của phòng, không quá số phút tối đa, chưa qua và trước tối đa 14 ngày.',
  'khong-con': 'Phòng hay lượt đặt này không còn nữa.',
  'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
  loi: 'Chưa làm được, hãy thử lại sau ít phút.',
};
