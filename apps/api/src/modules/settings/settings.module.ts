import { Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { BrandSettings } from './brand-settings.js';
import { OrgUnits } from './org-units.js';

type Raw = Record<string, unknown>;

/**
 * Cấu hình của quản trị trường. Vai trò tenant_admin không kèm quyền xem biểu ghi hay bạn đọc (docs/09, mục 9.5);
 * ngược lại cataloger không đổi được nhận diện.
 */
@Controller('v1/settings')
@Access({ roles: ['tenant_admin'] })
class SettingsController {
  constructor(
    @Inject(BrandSettings) private readonly brand: BrandSettings,
    @Inject(OrgUnits) private readonly units: OrgUnits,
  ) {}

  @Get('brand')
  brandView() {
    return this.brand.view();
  }

  @Put('brand/draft')
  saveDraft(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.brand.saveDraft(body ?? {}, user);
  }

  @Delete('brand/draft')
  discardDraft(@CurrentUser() user: Principal) {
    return this.brand.discardDraft(user);
  }

  @Post('brand/publish')
  @HttpCode(200)
  publish(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.brand.publish(body ?? {}, user);
  }

  @Post('brand/restore')
  @HttpCode(200)
  restore(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.brand.restore(body ?? {}, user);
  }

  @Get('org-units')
  orgUnits() {
    return this.units.list();
  }

  @Post('org-units')
  createOrgUnit(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.units.create(body ?? {}, user);
  }

  @Put('org-units/:code')
  updateOrgUnit(@Param('code') code: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.units.update(code, body ?? {}, user);
  }
}

@Module({ controllers: [SettingsController], providers: [BrandSettings, OrgUnits] })
export class SettingsModule {}
