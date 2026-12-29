import { Body, Controller, Get, HttpCode, Inject, Module, NotFoundException, type OnModuleInit, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Access, CurrentUser, type Principal, RecentAuth } from '../../auth/public.js';
import { declareFeature, Features } from '../events/public/features.js';
import { iamPersonalData } from './iam-source.js';
import { PersonalData } from './public/source.js';
import { Officer } from './officer.js';
import { Privacy } from './privacy.js';
import { PersonalDataRegistry } from './registry.js';

const FEATURE = 'privacy_requests';
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

/** "Dữ liệu của tôi" (docs/dac-ta/phap-ly-vn.md, mục 3.1). Chỉ của chính người gọi; tắt thì như không có. */
@Controller('v1/me/data')
@Access('member')
class MyDataController {
  constructor(
    @Inject(Privacy) private readonly privacy: Privacy,
    @Inject(Features) private readonly features: Features,
  ) {}

  private async on(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
  }

  @Get()
  async overview(@CurrentUser() { person }: Principal) {
    await this.on();
    return this.privacy.overview(person!.id);
  }

  @Post('export')
  @HttpCode(200)
  @RecentAuth()
  async export(@CurrentUser() { person }: Principal, @Res() reply: Reply) {
    await this.on();
    const file = await this.privacy.exportZip(person!.id);
    const day = new Date().toISOString().slice(0, 10);
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="du-lieu-ca-nhan-${day}.zip"`)
      .header('cache-control', 'no-store').send(file);
  }

  @Put('consents/:purpose')
  async consent(@Param('purpose') purpose: string, @Body() body: { granted?: unknown } | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.privacy.setConsent(person!.id, purpose, body?.granted);
  }

  @Post('requests')
  @RecentAuth()
  async create(@Body() body: { kind?: unknown; detail?: unknown } | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.privacy.create(person!.id, body?.kind, body?.detail);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.privacy.cancel(person!.id, id);
  }
}

type Raw = Record<string, unknown>;

/** Hàng chờ của người phụ trách dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.1, 3.3, 7). Vai trò quản trị không kèm quyền này. */
@Controller('v1/privacy/requests')
@Access({ roles: ['privacy_officer'] })
class OfficerController {
  constructor(
    @Inject(Officer) private readonly officer: Officer,
    @Inject(Features) private readonly features: Features,
  ) {}

  private async on(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
  }

  @Get()
  async list(@Query() query: Raw) {
    await this.on();
    return this.officer.list(query);
  }

  @Post()
  async create(@Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.createFor(body?.code, body?.kind, body?.detail, person!.id);
  }

  @Get(':id')
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    await this.on();
    return this.officer.detail(id);
  }

  @Post(':id/assign')
  @HttpCode(200)
  async assign(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.assign(id, body?.version, person!.id);
  }

  @Post(':id/respond')
  @HttpCode(200)
  async respond(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.respond(id, body?.version, body?.message, person!.id);
  }

  @Post(':id/extend')
  @HttpCode(200)
  async extend(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.extend(id, body?.version, body?.reason, person!.id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.close(id, body?.version, body?.outcome, 'done', person!.id);
  }

  @Post(':id/refuse')
  @HttpCode(200)
  async refuse(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.close(id, body?.version, body?.outcome, 'refused', person!.id);
  }

  @Post(':id/erase/propose')
  @HttpCode(200)
  @RecentAuth()
  async propose(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.proposeErase(id, body?.version, person!.id);
  }

  /** Người thứ hai duyệt: xoá thật, không hoàn tác được. */
  @Post(':id/erase/approve')
  @HttpCode(200)
  @RecentAuth()
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    await this.on();
    return this.officer.approveErase(id, body?.version, person!.id);
  }
}

/** Gỡ dấu "đã xoá" khi người đó quay lại học. */
@Controller('v1/privacy/identities')
@Access({ roles: ['privacy_officer'] })
class IdentityController {
  constructor(
    @Inject(Officer) private readonly officer: Officer,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Post('unmark')
  @HttpCode(200)
  async unmark(@Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
    return this.officer.unmark(body?.code, person!.id);
  }
}

@Module({
  imports: [DiscoveryModule],
  controllers: [MyDataController, OfficerController, IdentityController],
  providers: [
    Privacy, Officer, PersonalDataRegistry, iamPersonalData,
    declareFeature(FEATURE, 'Dữ liệu của tôi', 'Bạn đọc xem, tải về, đổi lựa chọn đồng ý và gửi yêu cầu sửa, xoá dữ liệu cá nhân của mình. Cần pháp chế của trường duyệt câu chữ trước khi bật.'),
  ],
  exports: [Privacy, PersonalDataRegistry],
})
export class PrivacyModule implements OnModuleInit {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(PersonalDataRegistry) private readonly registry: PersonalDataRegistry,
  ) {}

  /** Tìm mọi declarePersonalData() trong ứng dụng. */
  onModuleInit(): void {
    for (const { instance } of new Set(this.discovery.getProviders())) if (instance instanceof PersonalData) this.registry.register(instance);
  }
}
