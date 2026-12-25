import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

export interface Preference {
  readonly enabled: boolean;
  readonly address: string | null;
  readonly email: boolean;
  readonly lang: 'vi' | 'en';
  readonly quiet: { readonly from: string; readonly to: string } | null;
}

/** null: chưa đăng nhập, không phải bạn đọc của trường, hoặc trường chưa bật thông báo. */
export async function myPreference(): Promise<Preference | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    const mine = await callApi<Preference>(await currentHost(), '/v1/notifications/preference', { token });
    return mine.enabled ? mine : null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

/** Lời báo sau khi lưu. Chỉ nhận mã có trong bảng này. */
export const OUTCOMES: Record<string, string> = {
  luu: 'Đã lưu cách nhận thông báo.',
  gio: 'Chưa lưu được: hãy nhập giờ bắt đầu và giờ kết thúc khác nhau, hoặc bỏ chọn giờ yên lặng.',
  'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
  loi: 'Chưa làm được, hãy thử lại sau ít phút.',
};
