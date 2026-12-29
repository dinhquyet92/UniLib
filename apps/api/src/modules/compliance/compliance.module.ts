import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ObjectStorage } from '@unilib/storage';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AssistantModule } from '../assistant/public.js';
import { actorOf, CatalogModule } from '../catalog/public.js';
import { declareFeature, Features } from '../events/public/features.js';
import { PrivacyModule } from '../privacy/public.js';
import { Deliveries } from './deliveries.js';
import { listDeposits, saveDeposit } from './deposits.js';
import { listCollections, listFacilities, markCollections, saveFacility } from './facilities.js';
import { FulltextJob } from './fulltext-job.js';
import { IMPACT_NOTES, ImpactInventory } from './impact.js';
import { type Raw, yearOf } from './input.js';
import { Reports } from './reports.js';
import { addStandard, confirmStandard, DEFINITIONS, INDICATOR_KEYS, listStandards, updateStandard } from './standards.js';
import { XLSX } from './xlsx.js';

const FEATURE = 'compliance_reports';
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}
const download = (reply: Reply, type: string, { name, data }: { name: string; data: Buffer }) =>
  reply.header('content-type', type).header('content-disposition', `attachment; filename="${name}"`).header('cache-control', 'no-store').send(data);

/** Cờ tắt thì như không có. */
@Injectable()
class Gate {
  constructor(@Inject(Features) private readonly features: Features) {}

  async open(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
  }
}

/** Báo cáo theo thông tư (docs/dac-ta/phap-ly-vn.md, mục 3.7). */
@Controller('v1/compliance')
@Access({ roles: ['compliance_reporter'] })
class ComplianceReportController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Reports) private readonly reports: Reports,
    @Inject(Gate) private readonly gate: Gate,
  ) {}

  @Get('report')
  @Header('cache-control', 'no-store')
  async report(@Query('year') year: unknown) {
    await this.gate.open();
    return this.reports.view(yearOf(year));
  }

  @Get('report/export')
  async exportDraft(@Query('year') year: unknown, @Res() reply: Reply) {
    await this.gate.open();
    return download(reply, XLSX, await this.reports.export({ year: yearOf(year) }));
  }

  @Post('reports')
  async close(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.reports.close(yearOf(body?.year), body ?? {}, actorOf(user));
  }

  @Get('reports/:id')
  @Header('cache-control', 'no-store')
  async closed(@Param('id', ParseUUIDPipe) id: string) {
    await this.gate.open();
    return this.reports.closed(id);
  }

  @Get('reports/:id/export')
  async exportClosed(@Param('id', ParseUUIDPipe) id: string, @Res() reply: Reply) {
    await this.gate.open();
    return download(reply, XLSX, await this.reports.export({ id }));
  }

  @Get('standards')
  @Header('cache-control', 'no-store')
  async standards() {
    await this.gate.open();
    return {
      indicators: INDICATOR_KEYS.map((key) => ({ key, label: DEFINITIONS[key].label, unit: DEFINITIONS[key].unit })),
      standards: await this.db.transaction(listStandards),
    };
  }

  @Post('standards')
  async addStandard(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return { standards: await this.db.transaction((tx) => addStandard(tx, body ?? {}, actorOf(user))) };
  }

  @Put('standards/:id')
  async updateStandard(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return { standards: await this.db.transaction((tx) => updateStandard(tx, id, body ?? {}, actorOf(user))) };
  }

  @Post('standards/:id/confirm')
  @HttpCode(200)
  async confirmStandard(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return { standards: await this.db.transaction((tx) => confirmStandard(tx, id, body ?? {}, actorOf(user))) };
  }

  @Get('facilities')
  @Header('cache-control', 'no-store')
  async facilities(@Query('year') year: unknown) {
    await this.gate.open();
    const wanted = yearOf(year);
    return { year: wanted, facilities: await this.db.transaction((tx) => listFacilities(tx, wanted)) };
  }

  @Put('facilities/:libraryId')
  async saveFacility(@Param('libraryId', ParseUUIDPipe) libraryId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    const year = yearOf(body?.year);
    return { year, facilities: await this.db.transaction((tx) => saveFacility(tx, libraryId, year, body ?? {}, actorOf(user))) };
  }

  @Get('collections')
  @Header('cache-control', 'no-store')
  async collections() {
    await this.gate.open();
    return { collections: await this.db.transaction(listCollections) };
  }

  @Put('collections')
  async markCollections(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return { collections: await this.db.transaction((tx) => markCollections(tx, body ?? {}, actorOf(user))) };
  }
}

/** Bảng kê cho hồ sơ đánh giá tác động và hồ sơ cấp độ (mục 3.9). Chỉ loại dữ liệu và số lượng, không có dữ liệu của ai. */
@Controller('v1/compliance/impact')
@Access({ roles: ['compliance_reporter', 'privacy_officer'] })
class ImpactController {
  constructor(
    @Inject(ImpactInventory) private readonly inventory: ImpactInventory,
    @Inject(Gate) private readonly gate: Gate,
  ) {}

  @Get()
  @Header('cache-control', 'no-store')
  async read() {
    await this.gate.open();
    return { ...(await this.inventory.read()), notes: IMPACT_NOTES };
  }

  @Get('export')
  async export(@Res() reply: Reply) {
    await this.gate.open();
    return download(reply, XLSX, await this.inventory.export());
  }
}

/** Gói gửi Thư viện Quốc gia và theo dõi nộp luận án (mục 3.8). Không có đường nào tự gửi ra ngoài. */
@Controller('v1/compliance')
@Access({ roles: ['compliance_reporter'] })
class DeliveryController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Deliveries) private readonly deliveries: Deliveries,
    @Inject(Gate) private readonly gate: Gate,
  ) {}

  @Get('deliveries')
  @Header('cache-control', 'no-store')
  async list() {
    await this.gate.open();
    return this.deliveries.list();
  }

  @Post('deliveries')
  async create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.deliveries.create(body ?? {}, actorOf(user));
  }

  /** Đếm thử, không ghi gì. */
  @Post('deliveries/preview')
  @HttpCode(200)
  async preview(@Body() body: Raw | undefined) {
    await this.gate.open();
    return this.deliveries.preview(body ?? {});
  }

  @Get('deliveries/:id')
  @Header('cache-control', 'no-store')
  async detail(@Param('id', ParseUUIDPipe) id: string, @Query() query: Raw) {
    await this.gate.open();
    return this.deliveries.get(id, query);
  }

  @Put('deliveries/:id/items/:instanceId')
  async fulltext(@Param('id', ParseUUIDPipe) id: string, @Param('instanceId', ParseUUIDPipe) instanceId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.deliveries.fulltext(id, instanceId, body ?? {}, actorOf(user));
  }

  @Post('deliveries/:id/build')
  @HttpCode(200)
  async build(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.deliveries.build(id, body ?? {}, actorOf(user));
  }

  @Get('deliveries/:id/package')
  async package(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal, @Res() reply: Reply) {
    await this.gate.open();
    return download(reply, 'application/zip', await this.deliveries.package(id, actorOf(user)));
  }

  @Post('deliveries/:id/sent')
  @HttpCode(200)
  async sent(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.deliveries.sent(id, body ?? {}, actorOf(user));
  }

  @Post('deliveries/:id/confirm')
  @HttpCode(200)
  async confirm(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.deliveries.confirm(id, body ?? {}, actorOf(user));
  }

  @Get('thesis-deposits')
  @Header('cache-control', 'no-store')
  async deposits(@Query() query: Raw) {
    await this.gate.open();
    return this.db.transaction((tx) => listDeposits(tx, query));
  }

  @Put('thesis-deposits/:instanceId')
  async saveDeposit(@Param('instanceId', ParseUUIDPipe) instanceId: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.gate.open();
    return this.db.transaction((tx) => saveDeposit(tx, instanceId, body ?? {}, actorOf(user)));
  }
}

@Module({
  imports: [CatalogModule, PrivacyModule, AssistantModule],
  controllers: [ImpactController, ComplianceReportController, DeliveryController],
  providers: [
    declareFeature(FEATURE, 'Báo cáo thư viện và gửi Thư viện Quốc gia', 'Chỉ số theo thông tư, báo cáo năm, gói MARC gửi Thư viện Quốc gia, theo dõi nộp luận án. Ngưỡng nạp sẵn chưa đối chiếu với văn bản gốc: trường xác nhận từng ngưỡng.'),
    Gate, Reports, Deliveries, ImpactInventory,
    {
      provide: FulltextJob, inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => {
        // Khoá S3 'worker' chỉ được đọc khi việc chép chạy (ở worker); API không bao giờ chạm tới.
        const { s3Endpoint, secretsDir } = loadConfig();
        return new FulltextJob(db, tenants, new ObjectStorage(s3Endpoint, secretsDir, 'worker'));
      },
    },
  ],
})
export class ComplianceModule {}
