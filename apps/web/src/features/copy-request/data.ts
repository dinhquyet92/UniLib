import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';
import { asReader } from '../../lib/reading-api';

export interface MyRequest {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly label: string;
  /** null: tài liệu không còn công khai. */
  readonly title: string | null;
  readonly state: 'pending' | 'approved' | 'declined' | 'revoked' | 'expired';
  readonly createdAt: string;
  readonly validUntil: string | null;
  readonly downloadsLeft: number | null;
  readonly declineReason: string | null;
}
export interface CopyOption {
  readonly objectId: string;
  readonly label: string;
  readonly ask: 'request' | 'sign_in' | null;
  readonly latest: MyRequest | null;
}
export interface MyRequests { readonly enabled: boolean; readonly mediaUrl: string | null; readonly requests: MyRequest[] }

/** Tệp xin được bản sao. API lỗi thì coi như không có nút, trang tài liệu vẫn hiện. */
export async function copyOptions(instanceId: string): Promise<CopyOption[]> {
  try {
    return (await asReader<{ files: CopyOption[] }>(`/v1/copy-requests/options/${instanceId}`)).files;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) console.error('Không lấy được yêu cầu bản sao:', (error as Error).message);
    return [];
  }
}

/** null: chưa đăng nhập, không phải bạn đọc của trường, hoặc không lấy được lúc này. */
export async function myRequests(): Promise<MyRequests | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    return await callApi<MyRequests>(await currentHost(), '/v1/copy-requests', { token });
  } catch (error) {
    if (!(error instanceof ApiError && [401, 403].includes(error.status))) console.error('Không lấy được yêu cầu bản sao:', (error as Error).message);
    return null;
  }
}

/** Lời báo sau khi gửi. Chỉ nhận mã có trong bảng này. */
const OUTCOMES: Record<string, string> = {
  ok: 'Đã gửi yêu cầu. Thư viện sẽ trả lời bạn qua thông báo và ở trang Tài khoản.',
  invalid: 'Hãy cho biết bạn cần bản sao để làm gì, tối đa 1.000 ký tự.',
  already_pending: 'Bạn đã gửi yêu cầu cho tài liệu này và đang chờ thư viện trả lời.',
  daily_limit: 'Bạn đã gửi nhiều yêu cầu, thử lại ngày mai.',
  not_requestable: 'Tài liệu này hiện không xin bản sao được.',
  not_found: 'Tài liệu này hiện không xin bản sao được.',
  login: 'Hãy đăng nhập lại rồi thử lần nữa.',
  error: 'Chưa gửi được, hãy thử lại sau ít phút.',
};
export const outcomeOf = (code: unknown) =>
  typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? { good: code === 'ok', text: OUTCOMES[code] as string } : null;
