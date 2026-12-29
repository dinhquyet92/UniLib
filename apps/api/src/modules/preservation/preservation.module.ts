import { Module } from '@nestjs/common';
import { ObjectStorage } from '@unilib/storage';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { declareFeature, Features } from '../events/public/features.js';
import { Notifier } from '../notification/public/notify.js';
import { Fixity, FEATURE } from './fixity.js';
import { FixityReport } from './fixity-report.js';
import { PreservationController } from './preservation.controller.js';
import { TEMPLATES } from './templates.js';

/** Bảo quản tài liệu số: kiểm toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md). */
@Module({
  controllers: [PreservationController],
  providers: [
    declareFeature(FEATURE, 'Bảo quản tài liệu số', 'Kiểm toàn vẹn tệp gốc và bản đọc theo lô vào ban đêm, báo tệp hỏng hoặc mất cho người giữ vai trò Bảo quản tài liệu số. Chỉ phát hiện, không tự sửa.'),
    ...TEMPLATES,
    {
      provide: FixityReport,
      inject: [Database, Features],
      useFactory: (db: Database, features: Features) => new FixityReport(db, features),
    },
    {
      // Khoá S3 'worker' chỉ đọc khi việc chạy: API không có khoá này và cũng không chạy việc nền.
      provide: Fixity,
      inject: [Database, TenantContext, Features, Notifier],
      useFactory: (db: Database, tenants: TenantContext, features: Features, notifier: Notifier) => {
        const { s3Endpoint, secretsDir } = loadConfig();
        return new Fixity(db, tenants, new ObjectStorage(s3Endpoint, secretsDir, 'worker'), features, notifier);
      },
    },
  ],
})
export class PreservationModule {}
