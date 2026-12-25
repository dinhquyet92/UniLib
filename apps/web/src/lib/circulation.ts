import 'server-only';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { ApiError, callApi } from './api';
import { accessToken, currentHost } from './auth';

export interface MyLoan {
  id: string; barcode: string; title: string; instanceId: string; dueAt: string; overdue: boolean; renewals: number; maxRenewals: number;
  library: Record<string, string>; renewable: boolean; whyNotRenew: string | null;
}
export interface MyHold {
  id: string; title: string; instanceId: string; state: 'waiting' | 'ready'; pickupUntil: string | null; library: Record<string, string>; position: number | null;
  inTransit: boolean;
}
export interface PastLoan { id: string; title: string; instanceId: string; checkedOutAt: string; returnedAt: string; outcome: 'returned' | 'lost' }
export interface MyCirculation {
  keepHistory: boolean;
  history: PastLoan[];
  loans: MyLoan[];
  holds: MyHold[];
  balance: number;
  ledger: { id: string; kind: string; amount: number; createdAt: string; title: string | null; receipt: string | null; note: string | null }[];
}
export interface HoldOption { id: string; name: Record<string, string>; copies: number; available: number; canHold: boolean; transfer?: boolean }

/** Sách đang mượn, đặt trước và phí của người đang đăng nhập. null: chưa đăng nhập hoặc không phải bạn đọc của trường. */
export async function myCirculation(): Promise<MyCirculation | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    return await callApi<MyCirculation>(await currentHost(), '/v1/me/circulation', { token });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

export async function holdOptions(instanceId: string): Promise<HoldOption[]> {
  try {
    return await callApi<HoldOption[]>(await currentHost(), `/v1/instances/${instanceId}/hold-options`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
}

const base = new URL(process.env.API_URL ?? 'http://127.0.0.1:3001');

/**
 * Bạn đọc tự gia hạn, đặt trước, huỷ. Khác callApi ở chỗ giữ lại mã lỗi của API (ví dụ "available",
 * "already_held") để trang nói đúng lý do. Trả 'ok' hoặc mã lỗi.
 */
export async function asMember(path: string, body: object): Promise<string> {
  const token = await accessToken();
  if (!token) return 'login';
  const host = await currentHost();
  const text = JSON.stringify(body);
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = send(new URL(path, base), {
      method: 'POST',
      timeout: 10_000,
      headers: { host, accept: 'application/json', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve('ok');
        if (status === 401 || status === 403) return resolve('login');
        if (status === 404) return resolve('not_found');
        try {
          const { code } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { code?: unknown };
          resolve(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'error');
        } catch {
          resolve('error');
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error(`API không trả lời: ${path}`)));
    request.on('error', reject);
    request.end(text);
  });
}

/** Lời báo cho bạn đọc sau khi gia hạn, đặt trước hay huỷ. Chỉ nhận mã có trong bảng này. */
export const OUTCOMES: Record<string, string> = {
  renewed: 'Đã gia hạn.',
  held: 'Đã đặt trước. Khi sách về, thư viện sẽ giữ cho bạn và báo trên trang này.',
  cancelled: 'Đã huỷ đặt trước.',
  available: 'Cơ sở này còn sách trên kệ, bạn đến mượn trực tiếp nhé.',
  already_held: 'Bạn đã đặt trước tài liệu này rồi.',
  already_borrowed: 'Bạn đang mượn tài liệu này.',
  hold_limit: 'Bạn đã đặt trước đủ số tài liệu cho phép.',
  no_copies: 'Cơ sở này không có bản in cho mượn.',
  no_renewals_left: 'Đã hết số lần gia hạn.',
  overdue: 'Sách đã quá hạn nên không gia hạn được. Hãy trả sách tại quầy.',
  on_hold: 'Có người đang chờ tài liệu này nên không gia hạn được.',
  has_debt: 'Bạn còn nợ phí, hãy nộp trước rồi thử lại. Xem mục Phí ở trang Tài khoản.',
  patron_inactive: 'Hồ sơ của bạn đang bị khoá. Hãy liên hệ quầy thư viện.',
  no_affiliation: 'Thẻ của bạn đã hết hạn. Hãy liên hệ quầy thư viện.',
  no_rule: 'Thư viện chưa mở mượn cho trường hợp này. Hãy hỏi quầy thư viện.',
  not_open: 'Đặt trước này đã đóng.',
  history_on: 'Từ nay thư viện giữ lịch sử mượn của bạn. Chỉ bạn xem được.',
  history_off: 'Đã ngừng giữ lịch sử. Lượt đã trả quá 90 ngày sẽ không còn gắn với bạn.',
  not_found: 'Không còn tìm thấy mục này.',
  login: 'Hãy đăng nhập lại rồi thử lần nữa.',
  error: 'Chưa làm được, hãy thử lại sau ít phút.',
};

export const vnd = (amount: number) => `${new Intl.NumberFormat('vi-VN').format(amount)} đ`;
export const day = (at: string | null) =>
  at ? new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(at)) : '';
