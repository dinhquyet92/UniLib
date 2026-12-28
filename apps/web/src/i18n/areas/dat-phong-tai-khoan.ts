import { defineArea } from '../index';

/** Phần "Phòng đã đặt" trên trang Tài khoản (trang đặt phòng có tệp riêng của nhánh khác). */
export const datPhongTaiKhoan = defineArea(
  {
    outcomes: {
      dat: 'Đã đặt chỗ.',
      huy: 'Đã huỷ lượt đặt.',
      trung: 'Chưa đặt được: giờ này đã có người đặt, hoặc bạn đã đủ số lượt, hay trùng giờ với lượt khác của bạn.',
      gio: 'Chưa đặt được: giờ phải tròn 15 phút, trong giờ mở của phòng, không quá số phút tối đa, chưa qua và trước tối đa 14 ngày.',
      'khong-con': 'Phòng hay lượt đặt này không còn nữa.',
      'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
      loi: 'Chưa làm được, hãy thử lại sau ít phút.',
    } as Record<string, string>,
    title: 'Phòng đã đặt',
    none: 'Bạn chưa đặt phòng nào.',
    range: (from: string, to: string) => `${from} đến ${to}`,
    checkedIn: ' · đã nhận phòng',
    cancel: 'Huỷ',
    cancelLabel: (room: string, when: string) => `Huỷ lượt đặt ${room}, ${when}`,
    book: 'Đặt phòng hoặc chỗ ngồi',
  },
  {
    outcomes: {
      dat: 'Booked.',
      huy: 'Booking cancelled.',
      trung: 'Could not book: that time is taken, you have reached your limit, or it overlaps another booking of yours.',
      gio: 'Could not book: times must fall on 15-minute marks, within the room’s opening hours, not exceed the maximum length, not be in the past, and be at most 14 days ahead.',
      'khong-con': 'This room or booking no longer exists.',
      'dang-nhap': 'Please sign in again, then try once more.',
      loi: 'Could not complete that. Please try again in a few minutes.',
    } as Record<string, string>,
    title: 'Booked rooms',
    none: 'You have not booked any room.',
    range: (from: string, to: string) => `${from} to ${to}`,
    checkedIn: ' · checked in',
    cancel: 'Cancel',
    cancelLabel: (room: string, when: string) => `Cancel booking of ${room}, ${when}`,
    book: 'Book a room or a seat',
  },
);
