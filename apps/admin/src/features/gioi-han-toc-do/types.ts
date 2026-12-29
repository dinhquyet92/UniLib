export const API_ADMIN = 'api_admin';

export type Mode = 'off' | 'observe' | 'enforce';
export type Kind = 'ip' | 'campus' | 'lms' | 'client' | 'person';
export interface Limits { readonly perSecond: number; readonly burst: number }
export interface Rule extends Limits {
  readonly id: string;
  readonly kind: Kind;
  readonly network: string | null;
  readonly clientId: string | null;
  readonly note: string | null;
}
/** GET /v1/rate-limit (docs/dac-ta/api-cong-khai.md, mục 3.4). */
export interface RateLimitView {
  readonly mode: Mode;
  /** Cũng là ETag của cả cấu hình; gửi lại ở If-Match khi sửa. */
  readonly version: number;
  readonly ceiling: Limits;
  readonly defaults: Readonly<Record<'ip' | 'lms' | 'client' | 'person', Limits>>;
  readonly rules: readonly Rule[];
  readonly exceeded24h: Readonly<Record<string, number>>;
  /** shared: bộ đếm dùng chung giữa các máy chủ API. local: mỗi máy chủ đếm riêng (Valkey chưa nối hoặc đang hỏng). */
  readonly counter: 'shared' | 'local';
  readonly hasLms: boolean;
}

export const MODES: Readonly<Record<Mode, { label: string; about: string }>> = {
  off: { label: 'Tắt', about: 'Không đếm, không chặn.' },
  observe: { label: 'Chỉ theo dõi', about: 'Đếm số lượt vượt hạn mức nhưng không chặn ai. Dùng để biết hạn mức có hợp lý không trước khi chặn thật.' },
  enforce: { label: 'Chặn khi vượt', about: 'Vượt hạn mức thì API trả lỗi 429 và bảo chờ vài giây rồi gọi lại.' },
};
export const KINDS: Readonly<Record<Kind, string>> = {
  ip: 'Mỗi địa chỉ IP (mặc định)',
  campus: 'Dải IP của trường',
  lms: 'Dải IP của LMS',
  client: 'Máy gọi API',
  person: 'Mỗi người đăng nhập (mặc định)',
};
