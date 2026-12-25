export const WEBHOOK_ADMIN = 'webhook_admin';

export interface Endpoint {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly types: readonly string[];
  readonly enabled: boolean;
  /** Đang xoay khoá: tới lúc này vẫn ký thêm bằng khoá cũ. */
  readonly oldKeyUntil: string | null;
  readonly waiting: number;
  readonly sent: number;
  readonly failed: number;
  readonly errors: readonly { readonly label: string; readonly message: string; readonly count: number }[];
}
export interface WebhooksView {
  /** Người vận hành đã đặt khoá ký cho trường. */
  readonly ready: boolean;
  readonly events: readonly { readonly type: string; readonly label: string }[];
  readonly endpoints: readonly Endpoint[];
}
