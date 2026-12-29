import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

export type Status = 'submitted' | 'reviewing' | 'accepted' | 'declined' | 'duplicate' | 'withdrawn';
export interface Suggestion {
  readonly id: string;
  readonly kind: 'book' | 'journal' | 'database' | 'other';
  readonly title: string;
  readonly author: string | null;
  readonly identifier: string | null;
  readonly status: Status;
  readonly declineReason: string | null;
  readonly createdAt: string;
  readonly instanceId: string | null;
  readonly instanceTitle: string | null;
}
export interface Quota {
  readonly pending: number;
  readonly pendingLimit: number;
  readonly recent: number;
  readonly windowLimit: number;
  readonly windowDays: number;
  readonly nextAt: string | null;
}
export interface MySuggestions { readonly enabled: boolean; readonly suggestions: Suggestion[]; readonly quota: Quota | null }

/** null: chưa đăng nhập hoặc không phải bạn đọc của trường. */
export async function mySuggestions(): Promise<MySuggestions | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    return await callApi<MySuggestions>(await currentHost(), '/v1/suggestions', { token });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}
