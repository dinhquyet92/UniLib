import type { Problem, Sent } from './send';

/** Như send() của biên mục, nhưng tới phần mượn trả của API. Không bao giờ ném: hết giờ chờ (`signal`) cũng như mất mạng. */
export async function deskSend<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: object, signal?: AbortSignal): Promise<Sent<T>> {
  try {
    const response = await fetch(`/api/quay/${path}`, {
      method,
      headers: { 'x-unilib': '1', ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
      signal,
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data: data as T } : { ok: false, problem: { ...data, status: response.status } as Problem };
  } catch {
    return { ok: false, problem: { status: 0 } };
  }
}

export const AFFILIATIONS: Record<string, string> = {
  undergraduate: 'Sinh viên', postgraduate: 'Học viên sau đại học', lecturer: 'Giảng viên', staff: 'Cán bộ', alumni: 'Cựu sinh viên', guest: 'Khách',
};
export const LOAN_TYPES: Record<string, string> = { standard: 'Mượn về', short: 'Mượn ngắn hạn', reference: 'Chỉ đọc tại chỗ' };
export const LEDGER: Record<string, string> = { fine: 'Phạt quá hạn', lost_fee: 'Phí mất sách', payment: 'Đã nộp', waiver: 'Miễn giảm' };
export const STATUS: Record<string, string> = { active: 'Đang hoạt động', suspended: 'Bị khoá', departed: 'Đã rời trường', erased: 'Đã xoá' };

const vnd = new Intl.NumberFormat('vi-VN');
export const money = (amount: number) => `${vnd.format(amount)} đ`;
const day = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
export const date = (at: string | null) => (at ? day.format(new Date(at)) : '');
const moment = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });
export const when = (at: string) => moment.format(new Date(at));
export const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';
