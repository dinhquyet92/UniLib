import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { invalid } from '../catalog/public.js';
import { OpenPeriods } from './open-period.js';
import { RESTRICTED, Restrictions, type Tab, TABS } from './restrictions.js';
import { MANAGER } from './submissions.js';

type Raw = Record<string, unknown>;

/** Hạn chế công bố, trong ứng dụng quản trị. Mỗi lần ghi trả về lại danh sách đang xem. */
@Controller('v1/repository/restrictions')
@Access({ roles: [RESTRICTED] })
export class RestrictionsController {
  constructor(@Inject(Restrictions) private readonly restrictions: Restrictions) {}

  @Get()
  list(@Query('tab') tab: string | undefined, @CurrentUser() user: Principal) {
    const wanted = (tab ?? 'pending') as Tab;
    if (!TABS.includes(wanted)) throw invalid({ tab: 'Mục không đúng' });
    return this.restrictions.list(wanted, user);
  }

  @Post('new')
  @HttpCode(200)
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.create(body ?? {}, user);
  }

  /** Nút khẩn cấp nên thủ thư kho số cũng bấm được, dù không xem được phần còn lại của mục này. */
  @Post('stop')
  @HttpCode(200)
  @Access({ roles: [MANAGER, RESTRICTED] })
  stop(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.stop(body ?? {}, user);
  }

  @Put(':id')
  change(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.change(id, body ?? {}, user);
  }

  @Post(':id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.decide(id, body ?? {}, user);
  }

  @Post(':id/lift-request')
  @HttpCode(200)
  requestLift(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.requestLift(id, body ?? {}, user);
  }

  @Post(':id/lift')
  @HttpCode(200)
  lift(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.restrictions.lift(id, body ?? {}, user);
  }
}

/** Quy tắc thời gian công khai toàn văn theo bậc. */
@Controller('v1/repository/publication-rules')
@Access({ roles: [MANAGER] })
export class PublicationRulesController {
  constructor(@Inject(OpenPeriods) private readonly periods: OpenPeriods) {}

  @Get()
  list() {
    return this.periods.rules();
  }

  @Post('new')
  @HttpCode(200)
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.periods.createRule(body ?? {}, user);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.periods.updateRule(id, body ?? {}, user);
  }
}
