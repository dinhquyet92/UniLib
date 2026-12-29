export const AUDITOR = 'auditor';

export interface Entry {
  readonly id: string;
  /** ISO có micro giây, giờ UTC. */
  readonly at: string;
  readonly actorKind: 'person' | 'client' | 'system';
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly action: string;
  readonly resource: string;
  readonly ip: string | null;
  readonly detail: Record<string, unknown>;
}
/** GET /v1/audit (docs/dac-ta/api-cong-khai.md, mục 3.9). */
export interface Page {
  readonly items: readonly Entry[];
  readonly nextCursor: string | null;
  readonly retentionMonths: number;
}

/** Tên dễ đọc cho vài hành động hay gặp; hành động khác hiện nguyên mã. */
export const ACTIONS: Readonly<Record<string, string>> = {
  'access.denied': 'Bị chặn truy cập',
  'auth.login_failed': 'Đăng nhập không thành công',
  'audit.export': 'Xuất nhật ký',
  'audit.view_wide': 'Xem nhật ký khoảng rộng',
  'rate_limit.mode': 'Đổi chế độ giới hạn tốc độ',
  'rate_limit.rule_add': 'Thêm ngoại lệ giới hạn tốc độ',
  'rate_limit.rule_change': 'Sửa ngoại lệ giới hạn tốc độ',
  'rate_limit.rule_remove': 'Xoá ngoại lệ giới hạn tốc độ',
  'api_client.create': 'Khai máy gọi API',
  'api_client.update': 'Sửa máy gọi API',
  'api_client.delete': 'Xoá máy gọi API',
  'circulation.card.block': 'Chặn thẻ',
  'circulation.card.release': 'Gỡ chặn thẻ',
};
