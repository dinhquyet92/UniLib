import { Body, ConflictException, Controller, Get, Inject, Module, Put, Query, Res } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { today } from '../access/public.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { declareFeature, Features } from '../events/public/features.js';
import { RateLimitModule } from '../rate-limit/public.js';
import { accreditation, accreditationCsv } from './accreditation.js';
import { itemReport } from './counter.js';
import { Counter51Controller } from './counter51.controller.js';
import { dashboard, PERIODS, unusedCsv } from './dashboard.js';
import { Analytics } from './public/record.js';
import { UsageModule } from './public/usage.js';
import { Readings } from './readings.js';
import { parseSettings, saveSettings } from './settings.js';
import { SUSHI, SushiClientsController } from './sushi-clients.controller.js';
import { SushiController } from './sushi.controller.js';
import { UsageRollup } from './usage-rollup.js';
import { UsageController } from './usage.controller.js';

const FEATURE = 'analytics';
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

/** Số liệu sử dụng và báo cáo kiểm định (docs/dac-ta/analytics.md). */
@Controller('v1/analytics')
@Access({ roles: ['analyst'] })
class AnalyticsController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async overview(@Query('months') months: unknown) {
    const wanted = PERIODS.find((p) => p === Number(months)) ?? 12;
    if (!(await this.features.isOn(FEATURE))) return { enabled: false };
    return { enabled: true, ...(await this.db.transaction((tx) => dashboard(tx, wanted))) };
  }

  @Get('accreditation')
  async report() {
    if (!(await this.features.isOn(FEATURE))) return { enabled: false };
    return { enabled: true, ...(await this.db.transaction(accreditation)) };
  }

  @Get('unused')
  unused(@Res() reply: Reply) {
    return this.download(reply, 'text/csv', 'tai-lieu-khong-ai-dung.csv', unusedCsv);
  }

  @Get('accreditation/export')
  reportFile(@Res() reply: Reply) {
    return this.download(reply, 'text/csv', 'kiem-dinh-hoc-lieu.csv', accreditationCsv);
  }

  @Get('counter')
  counter(@Query('year') year: unknown, @Res() reply: Reply) {
    const now = Number(today().slice(0, 4));
    const wanted = year === undefined ? now : Number(year);
    if (!Number.isInteger(wanted) || wanted < 2000 || wanted > now) throw invalid({ year: `Chọn năm từ 2000 đến ${now}` });
    return this.download(reply, 'text/tab-separated-values', `counter-ir-${wanted}.tsv`, (tx) => itemReport(tx, wanted));
  }

  @Put('settings')
  async settings(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    await this.mustBeOn();
    const settings = parseSettings(body ?? {});
    const by = actorOf(user);
    await this.db.transaction(async (tx) => {
      await saveSettings(tx, settings, by);
      await audit(tx, by, 'analytics.setting.updated', 'analytics', { ...settings });
    });
    return settings;
  }

  private async mustBeOn() {
    if (!(await this.features.isOn(FEATURE))) throw new ConflictException({ code: 'feature_off', message: 'Tính năng thống kê đang tắt.' });
  }

  private async download(reply: Reply, type: string, name: string, make: (tx: Tx) => Promise<string>) {
    await this.mustBeOn();
    const body = await this.db.transaction(make);
    return reply.header('content-type', `${type}; charset=utf-8`).header('content-disposition', `attachment; filename="${name}"`).send(body);
  }
}

@Module({
  imports: [UsageModule, RateLimitModule],
  controllers: [AnalyticsController, UsageController, Counter51Controller, SushiClientsController, SushiController],
  providers: [
    declareFeature(FEATURE, 'Thống kê và báo cáo kiểm định', 'Bảng điều khiển lượt dùng, báo cáo độ phủ học liệu và số liệu COUNTER. Lượt đọc online vẫn được đếm ẩn danh khi đang tắt.'),
    declareFeature(SUSHI, 'Máy chủ SUSHI', 'Cho bên thu thập có khoá tự lấy báo cáo COUNTER của kho mỗi tháng. Khoá cấp ở màn hình Cấu hình SUSHI.'),
    Analytics,
    Readings,
    UsageRollup,
  ],
  exports: [Analytics],
})
export class AnalyticsModule {}
