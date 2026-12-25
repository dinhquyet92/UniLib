import 'server-only';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { ApiError, callApi } from './api';
import { currentHost } from './auth';

export interface Brand {
  readonly schoolName: Record<string, string>;
  readonly libraryName: Record<string, string>;
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly headingFont: string;
  readonly corner: string;
  /** Mã ảnh, xem ở /nhan-dien/{mã}; null là dùng hình vẽ sẵn. */
  readonly logo: string | null;
  readonly favicon: string | null;
  readonly hero: string | null;
}

export const brand = cache(async (): Promise<Brand> => {
  try {
    return await callApi<Brand>(await currentHost(), '/v1/brand');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
});
