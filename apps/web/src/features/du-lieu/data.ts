import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';

type Pair = { readonly vi: string; readonly en: string };

export const PURPOSES = ['history', 'optional_mail', 'personalisation', 'ai'] as const;
export type Purpose = (typeof PURPOSES)[number];
export const MANUAL_KINDS = ['rectify', 'erase', 'restrict', 'object'] as const;
export const OPEN_STATES = ['received', 'responded', 'processing'] as const;

export interface DataSource {
  readonly key: string;
  readonly label: Pair;
  readonly purpose: Pair;
  readonly keep: Pair;
  readonly basis: 'service' | 'legal' | 'consent' | 'security';
  readonly counts: Readonly<Record<string, number>>;
}

export interface DataRequest {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly detail: string | null;
  readonly receivedAt: string;
  readonly ackDueAt: string;
  readonly dueAt: string;
  readonly extendedUntil: string | null;
  readonly closedAt: string | null;
  readonly outcome: string | null;
}

export interface Overview {
  readonly sources: readonly DataSource[];
  readonly holds: readonly { readonly source: string; readonly code: string; readonly message: Pair }[];
  readonly consents: readonly { readonly purpose: string; readonly granted: boolean; readonly version: string; readonly at: string | null }[];
  readonly consentVersion: string;
  readonly requests: readonly DataRequest[];
}

export type MyData = { readonly kind: 'ok'; readonly overview: Overview } | { readonly kind: 'off' } | { readonly kind: 'anonymous' };

/** off: trường chưa bật "Dữ liệu của tôi" (API trả 404). anonymous: chưa đăng nhập hoặc không phải bạn đọc. */
export async function myData(): Promise<MyData> {
  const token = await accessToken();
  if (!token) return { kind: 'anonymous' };
  try {
    return { kind: 'ok', overview: await callApi<Overview>(await currentHost(), '/v1/me/data', { token }) };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) return { kind: 'off' };
      if (error.status === 401 || error.status === 403) return { kind: 'anonymous' };
    }
    throw error;
  }
}
