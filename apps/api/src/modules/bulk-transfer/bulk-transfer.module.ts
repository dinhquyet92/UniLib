import { Body, Controller, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ObjectStorage } from '@unilib/storage';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { declareFeature, Features } from '../events/public/features.js';
import { bulkDir } from './bulk-dir.js';
import { BulkExport } from './transfer-export.js';
import { BulkImport } from './transfer-import.js';
import { FEATURE, wholeSchool } from './support.js';

type Raw = Record<string, unknown>;
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

/** Nhập/xuất hàng loạt kiểu UniLib SAF (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6 và 3.7). */
@Controller('v1/bulk-transfer')
@Access({ roles: ['cataloger'] })
class BulkTransferController {
  constructor(
    @Inject(BulkExport) private readonly exporter: BulkExport,
    @Inject(BulkImport) private readonly importer: BulkImport,
    @Inject(Features) private readonly features: Features,
  ) {}

  /** Cờ bật chưa và máy chủ đã đặt BULK_DIR chưa, để màn hình nói đúng lý do khi chưa dùng được. */
  @Get('status')
  @Header('cache-control', 'no-store')
  async status(@CurrentUser() user: Principal) {
    wholeSchool(user);
    return { enabled: await this.features.isOn(FEATURE), exportDirReady: bulkDir() !== null };
  }

  @Get('exports')
  @Header('cache-control', 'no-store')
  exports(@CurrentUser() user: Principal) {
    return this.exporter.list(user);
  }

  @Post('exports')
  createExport(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.exporter.create(body ?? {}, user);
  }

  @Get('exports/:id')
  @Header('cache-control', 'no-store')
  oneExport(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.exporter.get(id, user);
  }

  /** Xuất chỉ metadata, tải ngay. */
  @Get('metadata')
  async metadata(@Query() query: Raw, @CurrentUser() user: Principal, @Res() reply: Reply) {
    const { type, body, name } = await this.exporter.metadata(query, user);
    return reply.header('content-type', type).header('content-disposition', `attachment; filename="${name}"`).header('cache-control', 'no-store').send(body);
  }

  @Get('imports')
  @Header('cache-control', 'no-store')
  imports(@CurrentUser() user: Principal) {
    return this.importer.list(user);
  }

  @Post('imports')
  begin(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.importer.begin({ name: body?.name }, user);
  }

  /** Kiểm một mục trước khi nhập, không ghi gì. */
  @Post('imports/preview-item')
  @HttpCode(200)
  preview(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.importer.addItem(null, body ?? {}, user, { dryRun: true });
  }

  @Post('imports/:id/items')
  addItem(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.importer.addItem(id, body ?? {}, user);
  }

  @Get('imports/:id')
  @Header('cache-control', 'no-store')
  oneImport(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.importer.status(id, user);
  }

  @Post('imports/:id/finish')
  @HttpCode(200)
  finish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.importer.finish(id, user);
  }

  @Post('imports/:id/undo')
  @HttpCode(200)
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.importer.undo(id, user);
  }
}

@Module({
  controllers: [BulkTransferController],
  providers: [
    declareFeature(FEATURE, 'Nhập/xuất hàng loạt', 'Xuất một bộ sưu tập thành gói UniLib SAF (kèm tệp gốc, có kiểm SHA-256) hoặc chỉ metadata; nhập gói về dạng bản nháp, chưa cho ai đọc. Chỉ người phụ trách biên mục toàn trường dùng được.'),
    {
      provide: BulkExport,
      inject: [Database, TenantContext, Features],
      useFactory: (db: Database, tenants: TenantContext, features: Features) => {
        // Khoá S3 'worker' chỉ được đọc khi việc xuất chạy (ở worker); API không bao giờ chạm tới.
        const { s3Endpoint, secretsDir } = loadConfig();
        return new BulkExport(db, tenants, features, new ObjectStorage(s3Endpoint, secretsDir, 'worker'));
      },
    },
    { provide: BulkImport, inject: [Database, Features], useFactory: (db: Database, features: Features) => new BulkImport(db, features) },
  ],
  exports: [BulkImport],
})
export class BulkTransferModule {}
