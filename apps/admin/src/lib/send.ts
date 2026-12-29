export interface Problem {
  readonly status: number;
  readonly code?: string;
  readonly message?: string;
  readonly fields?: Record<string, string>;
  readonly [key: string]: unknown;
}
export type Sent<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly problem: Problem };

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** Gọi API qua máy chủ của ứng dụng này. Không bao giờ ném: mất mạng cũng thành một lời báo cho thủ thư. */
export function send<T>(method: Method, path: string, body?: object | Blob): Promise<Sent<T>> {
  return sendTo<T>('bien-muc', method, path, body);
}

/** Phần cấu hình của quản trị trường, qua /api/cau-hinh. */
export function configure<T>(method: Method, path: string, body?: object): Promise<Sent<T>> {
  return sendTo<T>('cau-hinh', method, path, body);
}

/** Như send, qua cầu nối khác của ứng dụng này, ví dụ 'luan-van'. `extra`: header thêm, ví dụ `if-match` của màn hình dùng phiên bản. */
export async function sendTo<T>(bridge: string, method: Method, path: string, body?: object | Blob, extra: Record<string, string> = {}): Promise<Sent<T>> {
  try {
    const file = body instanceof Blob;
    const response = await fetch(`/api/${bridge}/${path}`, {
      method,
      headers: { 'x-unilib': '1', ...extra, ...(body && { 'content-type': file ? 'application/octet-stream' : 'application/json' }) },
      ...(body && { body: file ? body : JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data: data as T } : { ok: false, problem: { ...data, status: response.status } };
  } catch {
    return { ok: false, problem: { status: 0 } };
  }
}

/** Lời báo cho những lỗi không thuộc riêng mục nào của biểu mẫu. */
export function explain({ status, message, fields }: Problem): string {
  if (status === 0) return 'Không nối được với máy chủ. Nội dung bạn nhập vẫn còn, hãy kiểm tra mạng rồi thử lại.';
  if (status === 401) return 'Phiên làm việc đã hết. Mở trang này ở một thẻ khác, đăng nhập lại, rồi quay về đây bấm lưu lần nữa.';
  if (status === 403) return message && message !== 'Forbidden' ? message : 'Bạn không có quyền làm việc này.';
  if (status === 404) return 'Không còn tìm thấy mục này.';
  if (status === 413) return 'Tệp quá lớn. Mỗi lần gửi tối đa 10 MB.';
  if (fields) return Object.values(fields).join('. ');
  return status < 500 && message ? message : 'Máy chủ đang gặp lỗi. Nội dung bạn nhập vẫn còn, hãy thử lại sau ít phút.';
}
