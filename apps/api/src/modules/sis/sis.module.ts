import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { MachineClients, type MachineScope } from '../../auth/public/machine.js';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { actorOf, invalid } from '../catalog/public.js';
import { CirculationDeskModule } from '../circulation/public.js';
import { CourseModule } from '../course/public.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { ClearanceController, ClearanceWatch } from './clearance.js';
import { FolderFeed } from './folder-feed.js';
import { PeopleSync } from './people.js';
import { SisFeed } from './public/feed.js';
import { SisSync } from './sync.js';
import { sisData } from './personal-data.js';

type Raw = Record<string, unknown>;
/** Màn hình này chỉ khai máy hỏi không nợ. Trạm tự mượn có scope riêng và do phần khác khai. */
const SCOPE: MachineScope = 'clearance:read';

/** Đồng bộ đào tạo và hệ thống được hỏi không nợ (docs/dac-ta/sis.md, mục 7). */
@Controller('v1/sis')
@Access({ roles: ['sis_admin'] })
class SisController {
  constructor(
    @Inject(SisSync) private readonly sync: SisSync,
    @Inject(MachineClients) private readonly machines: MachineClients,
  ) {}

  @Post('people/preview')
  @HttpCode(200)
  preview(@Body() data: unknown, @Query('complete') complete: unknown) {
    return this.sync.preview(fileIn(data), complete === '1');
  }

  /** ?digest=…&name=…&complete=1&confirm=1 kèm lại nguyên tệp đã xem trước. */
  @Post('people')
  upload(@Body() data: unknown, @Query() raw: Raw, @CurrentUser() user: Principal) {
    const name = text(raw.name, 'name').normalize('NFC') || 'nguoi-hoc.csv';
    return this.sync.upload(fileIn(data), { digest: text(raw.digest, 'digest'), name, complete: raw.complete === '1', confirm: raw.confirm === '1' }, user);
  }

  @Get('runs')
  async runs() {
    return { runs: await this.sync.recent() };
  }

  @Post('runs/:id/approve')
  @HttpCode(200)
  async approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    await this.sync.approve(id, user);
    return { id };
  }

  @Get('clients')
  async clients() {
    return { clients: await this.machines.list(SCOPE) };
  }

  @Post('clients')
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.machines.create({ clientId: body?.clientId, name: body?.name, scope: SCOPE }, actorOf(user));
  }

  @Put('clients/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.machines.update(id, SCOPE, { name: body?.name, enabled: body?.enabled }, actorOf(user));
    return { id };
  }

  @Delete('clients/:id')
  @HttpCode(200)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    await this.machines.remove(id, SCOPE, actorOf(user));
    return { id };
  }
}

@Module({
  imports: [CirculationDeskModule, CourseModule],
  controllers: [SisController, ClearanceController],
  providers: [
    sisData,
    PeopleSync, SisSync, ClearanceWatch,
    // Có API của Quản lý đào tạo thì chọn cổng khác ở đây, theo dòng 'sis' trong tenancy.integration của trường.
    { provide: SisFeed, inject: [TenantContext], useFactory: (tenants: TenantContext) => new FolderFeed(loadConfig().sisDropDir, tenants) },
    { provide: MachineClients, inject: [Database], useFactory: (db: Database) => new MachineClients(db) },
    declareWebhookEvent('vn.edu.unilib.clearance.changed.v1', 'Tình trạng không nợ thay đổi'),
  ],
})
export class SisModule {}

function text(value: unknown, name: string): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 200 || /\p{C}/u.test(value)) throw new BadRequestException(`"${name}" không hợp lệ`);
  return value.trim();
}

function fileIn(data: unknown): Buffer {
  if (!Buffer.isBuffer(data) || data.length === 0) throw invalid({ file: 'Tệp trống hoặc gửi sai kiểu' });
  return data;
}
