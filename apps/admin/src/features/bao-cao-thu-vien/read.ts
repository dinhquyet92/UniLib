import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';

/** null: tính năng chưa bật, hoặc không có mục này (API trả 404 cho cả hai). */
export async function read<T>(path: string, token: string): Promise<T | null> {
  try {
    return await callApi<T>(await currentHost(), `/v1/compliance/${path}`, { token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
