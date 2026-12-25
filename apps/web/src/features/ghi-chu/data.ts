import 'server-only';
import { ApiError, callApi } from '../../lib/api';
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

/** Lời báo sau khi gửi biểu mẫu. Chỉ nhận mã có trong bảng này. */
export const OUTCOMES: Record<string, string> = {
  luu: 'Đã lưu.',
  xoa: 'Đã xoá.',
  sai: 'Chưa lưu được: kiểm tra nội dung, và tên tủ không được trùng.',
  day: 'Chưa lưu được: đã đủ số tủ hoặc số tài liệu cho phép.',
  'khong-con': 'Mục này không còn nữa.',
  'dang-nhap': 'Hãy đăng nhập lại rồi thử lần nữa.',
  loi: 'Chưa làm được, hãy thử lại sau ít phút.',
};
export const outcomeOf = (code: string | string[] | undefined) =>
  typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? { good: code === 'luu' || code === 'xoa', text: OUTCOMES[code]! } : undefined;
