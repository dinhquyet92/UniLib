import { Controller, Get, Inject } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { actorOf } from '../catalog/public.js';
import { Features } from '../events/public/features.js';

/** Cờ tính năng của chế độ mất mạng ở quầy (docs/dac-ta/offline-desk.md). */
export const OFFLINE = 'offline_desk';

/**
 * Hàng đợi nằm ở trình duyệt; API chỉ cho biết trường có bật không và ai đang đăng nhập. Khoá idempotency gắn với từng thủ
 * thư, nên trước khi gửi lại, trình duyệt phải biết người đang đăng nhập có đúng là người đã ghi không.
 */
@Controller('v1/circulation/offline')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class OfflineDeskController {
  constructor(@Inject(Features) private readonly features: Features) {}

  @Get()
  async status(@CurrentUser() user: Principal): Promise<{ enabled: boolean; staffId: string }> {
    return { enabled: await this.features.isOn(OFFLINE), staffId: actorOf(user) };
  }
}
