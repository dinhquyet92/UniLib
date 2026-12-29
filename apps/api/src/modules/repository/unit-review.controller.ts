import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { MANAGER, Submissions } from './submissions.js';
import { UnitReviewers } from './unit-review.js';

type Raw = Record<string, unknown>;

/** Khai người duyệt của từng khoa. */
@Controller('v1/repository/unit-reviewers')
@Access({ roles: [MANAGER] })
export class UnitReviewersController {
  constructor(@Inject(UnitReviewers) private readonly reviewers: UnitReviewers) {}

  @Get()
  list() {
    return this.reviewers.list();
  }

  @Post('new')
  @HttpCode(200)
  add(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.reviewers.add(body ?? {}, user);
  }

  @Post(':id/remove')
  @HttpCode(200)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.reviewers.remove(id, user);
  }
}

/**
 * Màn hình của người duyệt theo khoa, trong ứng dụng quản trị. Người duyệt không có vai trò nào nên endpoint chỉ đòi là thành viên;
 * Submissions đòi thêm phiên của ứng dụng quản trị (đã qua bước xác thực thứ hai) và đúng khoa.
 */
@Controller('v1/unit-reviews')
@Access('member')
export class UnitReviewsController {
  constructor(@Inject(Submissions) private readonly submissions: Submissions) {}

  /** Khoa người đang đăng nhập được duyệt. Trống: không phải người duyệt. */
  @Get('units')
  units(@CurrentUser() user: Principal) {
    return this.submissions.reviewedUnits(user);
  }

  @Get()
  queue(@CurrentUser() user: Principal) {
    return this.submissions.unitQueue(user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.getForUnit(id, user);
  }

  @Post(':id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.decideForUnit(id, body ?? {}, user);
  }

  @Post(':id/preview')
  @HttpCode(200)
  preview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.previewForUnit(id, user);
  }
}
