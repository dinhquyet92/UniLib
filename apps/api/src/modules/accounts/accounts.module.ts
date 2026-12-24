import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Module, Param, Post, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { AccountIssues } from './account-issues.js';

type Raw = Record<string, unknown>;
export const ROLE = 'patron_records';

/** Việc của cả trường, nên chỉ người được cấp vai trò cho toàn trường (không gắn với một cơ sở). */
function staffId(user: Principal): string {
  if (!user.roles.some(({ role, libraryId }) => role === ROLE && libraryId === null)) {
    throw new ForbiddenException('Chỉ người quản lý tài khoản bạn đọc toàn trường mới xử lý được.');
  }
  return user.person!.id;
}

/** Màn hình "Tài khoản chưa khớp" của ứng dụng thủ thư (docs/18, mục 18.3). */
@Controller('v1/account-issues')
@Access({ roles: [ROLE] })
class AccountIssuesController {
  constructor(@Inject(AccountIssues) private readonly issues: AccountIssues) {}

  @Get()
  list(@Query('state') state: string | undefined, @CurrentUser() user: Principal) {
    staffId(user);
    return this.issues.list(state === 'resolved' ? 'resolved' : 'open').then((issues) => ({ issues }));
  }

  @Get('people')
  lookup(@Query('code') code: string | undefined, @CurrentUser() user: Principal) {
    staffId(user);
    return this.issues.lookup(code).then((person) => ({ person }));
  }

  @Post(':id/link')
  @HttpCode(200)
  link(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.issues.link(id, body ?? {}, staffId(user));
  }

  @Post(':id/relink')
  @HttpCode(200)
  relink(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.issues.relink(id, body ?? {}, staffId(user));
  }

  @Post(':id/dismiss')
  @HttpCode(200)
  dismiss(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.issues.dismiss(id, body ?? {}, staffId(user));
  }
}

@Module({
  controllers: [AccountIssuesController],
  providers: [{ provide: AccountIssues, inject: [Database], useFactory: (db: Database) => new AccountIssues(db) }],
  exports: [AccountIssues],
})
export class AccountsModule {}
