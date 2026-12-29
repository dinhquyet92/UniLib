import { Controller, Get, Inject, Module, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Labels } from './labels.js';

/** Nhãn bản in: người biên mục và quầy. Thẻ bạn đọc: chỉ quầy (docs/dac-ta/ill-nhan-authority.md, mục 3.2). */
@Controller('v1/labels')
class LabelController {
  constructor(@Inject(Labels) private readonly labels: Labels) {}

  @Get('items')
  @Access({ roles: ['cataloger', 'circulation_desk', 'circulation_manager'] })
  items(@Query() query: Record<string, unknown>, @CurrentUser() user: Principal) {
    return this.labels.items(query, user);
  }

  /** Cơ sở mà người dùng được in nhãn, cho ô chọn ở màn hình In nhãn. */
  @Get('libraries')
  @Access({ roles: ['cataloger', 'circulation_desk', 'circulation_manager'] })
  libraries(@CurrentUser() user: Principal) {
    return this.labels.libraries(user);
  }

  @Get('cards')
  @Access({ roles: ['circulation_desk', 'circulation_manager'] })
  cards(@Query() query: Record<string, unknown>, @CurrentUser() user: Principal) {
    return this.labels.cards(query, user);
  }
}

/** In nhãn và thẻ: chỉ đọc, không bảng mới. */
@Module({ controllers: [LabelController], providers: [Labels] })
export class LabelModule {}
