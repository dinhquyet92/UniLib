import 'server-only';
import { headers } from 'next/headers';
import { ApiError, callApi } from './api';
import { accessToken, currentHost } from './auth';
import type { Reading } from './reading';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Gọi API thay bạn đọc, kèm địa chỉ mạng thật của họ: có tài liệu chỉ đọc được tại thư viện.
 * Đã đăng nhập mà hồ sơ bị khoá thì được đối xử như khách chưa đăng nhập, giống phần còn lại của cổng.
 */
export async function asReader<T>(path: string, body?: object): Promise<T> {
  const [host, token] = [await currentHost(), await accessToken()];
  const forwardedFor = (await headers()).get('x-forwarded-for') ?? undefined;
  const call = (as: string | null) => callApi<T>(host, path, { body, forwardedFor, token: as ?? undefined });
  try {
    return await call(token);
  } catch (error) {
    if (token && error instanceof ApiError && (error.status === 401 || error.status === 403)) return call(null);
    throw error;
  }
}

export const readings = (instanceId: string) => asReader<Reading[]>(`/v1/instances/${instanceId}/readings`);

export async function readingObject(id: string): Promise<(Reading & { instanceId: string; title: string | null; openUrl: string | null; reviewing: boolean }) | null> {
  if (!UUID.test(id)) return null;
  try {
    return await asReader(`/v1/digital-objects/${id}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** Chỉ bạn đọc có hồ sơ mới được nhớ trang. */
export async function readingPosition(id: string): Promise<number | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    return (await callApi<{ page: number | null }>(await currentHost(), `/v1/reading-positions/${id}`, { token })).page;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 403)) console.error('Không đọc được trang đang đọc:', (error as Error).message);
    return null;
  }
}

export async function saveReadingPosition(id: string, page: number): Promise<void> {
  const token = await accessToken();
  if (token) await callApi(await currentHost(), `/v1/reading-positions/${id}`, { token, body: { page } });
}
