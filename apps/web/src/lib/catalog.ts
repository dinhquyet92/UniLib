import 'server-only';
import { cache } from 'react';
import { ApiError, callApi } from './api';
import { accessToken, currentHost } from './auth';

export interface Segment {
  readonly text: string;
  readonly match: boolean;
}
export type Online = 'open' | 'signed_in' | 'restricted';

export interface SearchResult {
  readonly id: string;
  readonly kind: string;
  readonly language: string;
  readonly publishedYear: number | null;
  readonly title: Segment[];
  readonly subtitle: string | null;
  readonly authors: string[];
  readonly summary: Segment[] | null;
  readonly online: Online | null;
  readonly copies: { total: number; onShelf: number; shelf: string | null };
  /** Khớp trong nội dung tài liệu số (docs/16): trang khớp nhất và đoạn trích. */
  readonly inText: { objectId: string; page: number; pages: number; excerpt: Segment[] } | null;
}
export interface SearchPage {
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly mode: 'full' | 'loose' | 'simple';
  readonly accented: string | null;
  readonly facets: {
    readonly kinds: { key: string; count: number }[];
    readonly periods: { key: string; count: number; from?: number; to?: number }[];
    readonly languages: { key: string; count: number }[];
    readonly units?: { key: string; label: string; count: number }[];
    /** 20 mục đầu theo số lượng, mục đang chọn lên đầu kể cả số 0. key: "a:…"/"n:…" (tác giả), mã chủ đề, mã bộ sưu tập. */
    readonly authors?: { key: string; label: string; count: number }[];
    readonly subjects?: { key: string; label: string; count: number }[];
    readonly collections?: { key: string; label: string; count: number }[];
  } | null;
  readonly results: SearchResult[];
}

export interface Instance {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly abstract: Record<string, string> | null;
  readonly orgUnit: { code: string; name: Record<string, string> } | null;
  readonly contributors: { name: string; role: string }[];
  readonly subjects: string[];
  readonly identifiers: { scheme: string; value: string }[];
  readonly online: { label: string; access: Online }[];
  readonly copies: {
    barcode: string;
    library: Record<string, string>;
    shelf: string | null;
    callNumber: string | null;
    loanType: string;
    state: 'on_shelf' | 'on_loan' | 'reserved' | 'in_transit';
    dueAt: string | null;
  }[];
}

/** 'invalid': địa chỉ sai tham số. 'busy': tìm kiếm tạm thời không chạy được. */
export async function search(query: URLSearchParams): Promise<SearchPage | 'invalid' | 'busy'> {
  const [host, token] = [await currentHost(), await accessToken()];
  // Đã đăng nhập thì tìm cả trong nội dung tài liệu chỉ thành viên được đọc. Mã hết hạn: tìm như khách.
  const ask = (as: string | null) => callApi<SearchPage>(host, `/v1/search?${query}`, { token: as ?? undefined });
  try {
    try {
      return await ask(token);
    } catch (error) {
      if (token && error instanceof ApiError && (error.status === 401 || error.status === 403)) return await ask(null);
      throw error;
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) return 'invalid';
    console.error('Tìm kiếm lỗi:', (error as Error).message);
    return 'busy';
  }
}

export const instance = cache(async (id: string): Promise<Instance | null> => {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  try {
    return await callApi<Instance>(await currentHost(), `/v1/instances/${id}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
});

export interface Citation {
  readonly apa: { text: string; italic: boolean }[];
}

/** null: không dựng được trích dẫn lúc này; trang tài liệu vẫn hiện. */
export async function citation(id: string): Promise<Citation | null> {
  try {
    return await callApi<Citation>(await currentHost(), `/v1/instances/${id}/cite`);
  } catch (error) {
    console.error('Không lấy được trích dẫn:', (error as Error).message);
    return null;
  }
}
