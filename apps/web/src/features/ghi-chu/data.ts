import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { ghiChu } from '../../i18n/areas/ghi-chu';
import { accessToken, currentHost } from '../../lib/auth';

export interface Note {
  readonly id: string;
  readonly objectId: string;
  readonly page: number;
  readonly body: string;
  readonly quote: string | null;
  readonly sectionId: string | null;
  /** null: tài liệu không còn công bố. */
  readonly title: string | null;
  readonly label: string;
}
export interface Section {
  readonly id: string;
  readonly courseCode: string;
  readonly term: string;
}
export interface Shelf {
  readonly id: string;
  readonly name: string;
  readonly items: { readonly instanceId: string; readonly title: string | null }[];
}

/** null: chưa đăng nhập, hoặc không phải bạn đọc của trường. */
async function ofMember<T>(path: string): Promise<T | null> {
  const token = await accessToken();
  if (!token) return null;
  try {
    return await callApi<T>(await currentHost(), path, { token });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}
export const myNotes = () => ofMember<{ notes: Note[]; sections: Section[] }>('/v1/notes');
export const myShelves = () => ofMember<Shelf[]>('/v1/shelves');

/** Lời báo sau khi gửi biểu mẫu: chuỗi ở i18n/areas/ghi-chu.ts (outcomes). Chỉ nhận mã có trong bảng đó. */
export const outcomeOf = (code: string | string[] | undefined, outcomes: Readonly<Record<string, string>> = ghiChu.vi.outcomes) =>
  typeof code === 'string' && Object.hasOwn(outcomes, code) ? { good: code === 'luu' || code === 'xoa', text: outcomes[code]! } : undefined;
