import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

export interface MyIllRequest {
  readonly id: string;
  readonly kind: 'loan' | 'copy';
  readonly state: 'requested' | 'approved' | 'shipped' | 'received' | 'returned' | 'cancelled';
  readonly title: string;
  readonly author: string | null;
  readonly note: string | null;
  readonly createdAt: string;
  readonly dueAt: string | null;
  readonly reason: string | null;
  readonly closed: boolean;
  readonly overdue: boolean;
  readonly cancellable: boolean;
}
export interface MyIll { readonly enabled: boolean; readonly limit: number; readonly requests: MyIllRequest[] }

/** null: chưa đăng nhập, trường chưa bật, hoặc không lấy được lúc này (các phần khác của trang Tài khoản vẫn hiện). */
export async function myIll(): Promise<MyIll | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    const mine = await callApi<MyIll>(await currentHost(), '/v1/me/ill/requests', { token });
    return mine.enabled ? mine : null;
  } catch (error) {
    if (!(error instanceof ApiError && [401, 403].includes(error.status))) console.error('Không lấy được yêu cầu liên thư viện:', (error as Error).message);
    return null;
  }
}

/** Lời báo sau khi gửi biểu mẫu. Chỉ nhận mã có trong bảng này. */
const OUTCOMES: Record<string, string> = {
  gui: 'Đã gửi yêu cầu. Thư viện sẽ tìm nơi có tài liệu và báo bạn ở đây.',
  huy: 'Đã huỷ yêu cầu.',
  'qua-han-muc': 'Bạn đã có 5 yêu cầu đang mở. Hãy huỷ bớt, hoặc chờ thư viện xử lý xong.',
  sai: 'Chưa gửi được: hãy nhập nhan đề, và kiểm tra độ dài các ô.',
  'da-doi': 'Yêu cầu này đã đổi, hoặc biểu mẫu đã được gửi trước đó. Hãy xem lại danh sách bên dưới.',
  'khong-con': 'Không còn tìm thấy yêu cầu này.',
  'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
  loi: 'Chưa làm được, hãy thử lại sau ít phút.',
};
export const outcomeOf = (code: unknown) =>
  typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? { good: code === 'gui' || code === 'huy', text: OUTCOMES[code] as string } : null;
