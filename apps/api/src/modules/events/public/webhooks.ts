import type { FactoryProvider } from '@nestjs/common';

/** Một loại sự kiện được phép gửi ra ngoài qua webhook. */
export class WebhookEvent {
  constructor(
    readonly type: string,
    /** Cho người quản lý webhook đọc khi chọn. */
    readonly label: string,
  ) {}
}

/**
 * Thêm vào `providers` của module phát sự kiện. Sự kiện chưa khai thì chỉ dùng bên trong, không hệ thống ngoài nào chọn được:
 * trước khi khai, xem `data` có gì không nên ra khỏi thư viện (docs/dac-ta/events.md, mục 4).
 */
export const declareWebhookEvent = (type: string, label: string): FactoryProvider<WebhookEvent> => ({
  provide: Symbol(`webhook:${type}`), useFactory: () => new WebhookEvent(type, label),
});
