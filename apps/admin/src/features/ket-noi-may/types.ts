export const API_ADMIN = 'api_admin';

export type Warning = 'expired' | 'expires_soon' | 'unused_90_days' | 'no_contact';
/** GET /v1/api-clients (docs/dac-ta/api-cong-khai.md, mục 3.6). */
export interface Client {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly enabled: boolean;
  readonly contact: string | null;
  readonly expiresAt: string | null;
  readonly lastUsedAt: string | null;
  readonly replacesId: string | null;
  /** Gửi lại ở If-Match khi sửa hoặc xoá. */
  readonly version: number;
  readonly warnings: readonly Warning[];
}
export interface Scope { readonly scope: string; readonly about: string }

export const WARNINGS: Readonly<Record<Warning, string>> = {
  expired: 'Đã hết hạn, máy này không gọi được nữa',
  expires_soon: 'Sắp hết hạn trong 30 ngày',
  unused_90_days: 'Chưa dùng trong 90 ngày, có thể bỏ',
  no_contact: 'Chưa ghi người phụ trách',
};
