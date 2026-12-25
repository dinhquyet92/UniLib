import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

export interface MyPayment {
  readonly enabled: boolean;
  readonly balance: number;
  readonly account: { readonly bankName: string; readonly accountNumber: string; readonly accountName: string };
  readonly reference: string | null;
  readonly qr: string | null;
}

/** null: chưa đăng nhập, không phải bạn đọc của trường, hoặc trường chưa bật nộp phí bằng chuyển khoản. */
export async function myPayment(): Promise<MyPayment | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    const mine = await callApi<MyPayment>(await currentHost(), '/v1/payments/me', { token });
    return mine.enabled ? mine : null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}
