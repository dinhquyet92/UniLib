import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';

/** Thẻ tài liệu của API duyệt kho (cùng dạng InstanceCard của API). */
export interface Card {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publishedYear: number | null;
  readonly abstract: Record<string, string> | null;
  readonly authors: string[];
}
export interface CollectionNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: { vi: string; en?: string };
  readonly count: number;
  readonly countTotal: number;
}
export interface Cards { readonly items: Card[]; readonly nextCursor: string | null }
export interface LabelledCards extends Cards { readonly label: string }
export interface Entries<T> { readonly items: T[]; readonly nextCursor: string | null }
export interface AuthorEntry { readonly key: string; readonly label: string; readonly count: number }
export interface SubjectEntry { readonly authorityId: string; readonly label: string; readonly count: number }
export interface YearEntry { readonly year: number | null; readonly count: number }
export interface CollectionPage extends Cards {
  readonly collection: CollectionNode;
  readonly ancestors: CollectionNode[];
  readonly children: CollectionNode[];
}

/**
 * 'bad-cursor': con trỏ trang hỏng, quay về đầu danh sách. 'missing': không có mục này (404).
 * 'busy': API không trả lời được; trang hiện thông báo tạm gián đoạn, không phải trang lỗi.
 */
export type Outcome<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly reason: 'bad-cursor' | 'missing' | 'busy' };

export async function browse<T>(path: string): Promise<Outcome<T>> {
  const host = await currentHost(); // ngoài try: lỗi "trang động" của Next phải đi tiếp lên, không được nuốt
  try {
    return { ok: true, data: await callApi<T>(host, path) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { ok: false, reason: 'missing' };
    if (error instanceof ApiError && error.status === 400) return { ok: false, reason: 'bad-cursor' };
    console.error('Duyệt kho lỗi:', (error as Error).message);
    return { ok: false, reason: 'busy' };
  }
}

/** Gọi như browse, nhưng con trỏ hỏng thì thử lại từ đầu và báo cho trang biết để hiện một dòng thông báo. */
export async function browseFrom<T>(path: string, cursor: string | undefined): Promise<Outcome<T> & { readonly reset?: boolean }> {
  const join = path.includes('?') ? '&' : '?';
  if (!cursor) return browse<T>(path);
  const first = await browse<T>(`${path}${join}cursor=${encodeURIComponent(cursor)}`);
  if (first.ok || first.reason !== 'bad-cursor') return first;
  return { ...(await browse<T>(path)), reset: true };
}
