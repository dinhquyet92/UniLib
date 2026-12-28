import { defineArea } from '../index';

/** Chọn cách nhận thông báo qua email. */
export const thongBao = defineArea(
  {
    outcomes: {
      luu: 'Đã lưu cách nhận thông báo.',
      gio: 'Chưa lưu được: hãy nhập giờ bắt đầu và giờ kết thúc khác nhau, hoặc bỏ chọn giờ yên lặng.',
      'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
      loi: 'Chưa làm được, hãy thử lại sau ít phút.',
    } as Record<string, string>,
    title: 'Thông báo qua email',
    sentTo: (address: string) => `Thư nhắc hạn trả, báo sách đặt trước đã về và trạng thái luận văn gửi tới ${address}.`,
    noAddress: 'Hồ sơ của bạn chưa có địa chỉ email nên thư viện chưa gửi thư được. Hãy báo quầy thư viện để bổ sung.',
    receive: 'Nhận email từ thư viện',
    quiet: 'Không gửi trong giờ yên lặng',
    from: 'Từ',
    to: 'Đến',
    mailLang: 'Ngôn ngữ của thư',
    save: 'Lưu cách nhận thông báo',
  },
  {
    outcomes: {
      luu: 'Notification preferences saved.',
      gio: 'Could not save: enter different start and end times, or untick quiet hours.',
      'dang-nhap': 'Please sign in again, then try once more.',
      loi: 'Could not complete that. Please try again in a few minutes.',
    } as Record<string, string>,
    title: 'Email notifications',
    sentTo: (address: string) => `Due-date reminders, notices that a held item has arrived, and thesis status updates are sent to ${address}.`,
    noAddress: 'Your record has no email address, so the library cannot send you email. Ask the library desk to add one.',
    receive: 'Receive email from the library',
    quiet: 'Do not send during quiet hours',
    from: 'From',
    to: 'To',
    mailLang: 'Language of emails',
    save: 'Save notification preferences',
  },
);
