import { Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, StreamableFile } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { SandboxProcessor, VirusScanner } from '../repository/public/scan.js';
import { BrandImages } from './brand-images.js';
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
    @Inject(BrandImages) private readonly images: BrandImages,
  ) {}

  @Post('brand/images/:kind')
  @HttpCode(200)
  uploadImage(@Param('kind') kind: string, @Body() data: unknown, @CurrentUser() user: Principal) {
    return this.images.upload(kind, data, user);
  }

  @Get('brand/images/:id')
  imageStatus(@Param('id', ParseUUIDPipe) id: string) {
    return this.images.status(id);
  }

  @Get('brand/images/:id/content')
  async imageContent(@Param('id', ParseUUIDPipe) id: string) {
    const { image, mediaType } = await this.images.content(id);
    return new StreamableFile(image, { type: mediaType });
  }

  @Put('brand/draft/images')
  setImage(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.brand.setImage(body ?? {}, user);
  }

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

@Module({
  controllers: [SettingsController],
  providers: [
    BrandSettings,
    OrgUnits,
    {
      provide: BrandImages,
      inject: [Database],
      useFactory: (db: Database) => {
        const { clamd, fileProcessor } = loadConfig();
        return new BrandImages(db, new VirusScanner(clamd.host, clamd.port), fileProcessor && new SandboxProcessor(fileProcessor));
      },
    },
  ],
})
export class SettingsModule {}
