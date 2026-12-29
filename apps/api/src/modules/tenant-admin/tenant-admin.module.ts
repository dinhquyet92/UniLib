import { Body, Controller, Get, HttpCode, Inject, Module, Param, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal, RecentAuth, RoleRegistry } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { LoginSettings } from './login-settings.js';
import { ADMIN, StaffRoles } from './staff-roles.js';

type Raw = Record<string, unknown>;

/**
 * Phân quyền và cấu hình đăng nhập của quản trị trường (docs/18, mục 18.4). Vai trò tenant_admin không kèm quyền xem
 * bạn đọc hay biểu ghi (docs/09, mục 9.5); ngược lại các vai trò nghiệp vụ không vào được đây.
 */
@Controller('v1/tenant-admin')
@Access({ roles: [ADMIN] })
export class TenantAdminController {
  constructor(
    @Inject(StaffRoles) private readonly roles: StaffRoles,
    @Inject(LoginSettings) private readonly login: LoginSettings,
  ) {}

  @Get('roles')
  view(@CurrentUser() user: Principal) {
    return this.roles.view(user.person!.id);
  }

  @Get('people')
  lookup(@Query('code') code: string | undefined) {
    return this.roles.lookup(code).then((person) => ({ person }));
  }

  @Post('roles')
  @RecentAuth()
  grant(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.roles.grant(body ?? {}, user.person!.id);
  }

  @Post('roles/:id/revoke')
  @RecentAuth()
  @HttpCode(200)
  async revoke(@Param('id') id: string, @CurrentUser() user: Principal) {
    await this.roles.revoke(id, user.person!.id);
    return { revoked: id };
  }

  @Get('login')
  loginView() {
    return this.login.view();
  }

  @Put('login')
  @RecentAuth()
  loginSave(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.login.save(body ?? {}, user.person!.id);
  }
}

@Module({
  controllers: [TenantAdminController],
  providers: [
    { provide: StaffRoles, inject: [Database, RoleRegistry], useFactory: (db: Database, roles: RoleRegistry) => new StaffRoles(db, roles) },
    { provide: LoginSettings, inject: [Database], useFactory: (db: Database) => new LoginSettings(db, loadConfig().allowHttp) },
  ],
})
export class TenantAdminModule {}
