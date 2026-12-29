import { Module } from '@nestjs/common';
import { ObjectStorage } from '@unilib/storage';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { Addresses } from '../../tenancy/addresses.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AccessModule, Policies } from '../access/public.js';
import { SandboxProcessor } from './file-processor.js';
import { Ingestion } from './ingestion.js';
import { OnlineDocuments } from './online-documents.js';
import { PageRendering } from './page-render.js';
import { Reprocessing } from './reprocess.js';
import { RepositoryController } from './repository.controller.js';
import { declareFeature, Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { Notifier } from '../notification/public/notify.js';
import { OpenPeriods } from './open-period.js';
import { PublicationRulesController, RestrictionsController } from './restrictions.controller.js';
import { FEATURE, Restrictions } from './restrictions.js';
import { TEMPLATES } from './templates.js';
import { LibrarySubmissionsController, SubmissionsController } from './submissions.controller.js';
import { SimilarityGate } from './similarity.js';
import { Submissions } from './submissions.js';
import { SubmissionTargets, SubmissionTargetsController } from './targets.js';
import { UnitReviewersController, UnitReviewsController } from './unit-review.controller.js';
import { UnitReviewers } from './unit-review.js';
import { Uploads } from './uploads.js';
import { VirusScanner } from './virus-scanner.js';
import { repositoryData } from './personal-data.js';

// Khoá S3 chỉ được đọc khi dùng tới: API chỉ cần khoá 'upload', worker chỉ cần khoá 'worker'.
const storage = (identity: 'upload' | 'worker') => {
  const { s3Endpoint, secretsDir } = loadConfig();
  return new ObjectStorage(s3Endpoint, secretsDir, identity);
};

// Lệnh phụ (ingest, render-pages...) chỉ nạp module này, không có cờ và thông báo: coi như tính năng tắt.
const OPTIONAL = [{ token: Features, optional: true }, { token: Notifier, optional: true }];
const OFF = { isOn: async () => false } as unknown as Features;
const SILENT = { send: async () => undefined, cancel: async () => undefined } as unknown as Notifier;

@Module({
  imports: [AccessModule],
  controllers: [RepositoryController, SubmissionsController, LibrarySubmissionsController, SubmissionTargetsController, RestrictionsController, PublicationRulesController, UnitReviewersController, UnitReviewsController],
  providers: [
    repositoryData,
    ...TEMPLATES,
    declareFeature(FEATURE, 'Hạn chế công bố và công khai toàn văn luận văn', 'Người nộp đề nghị hạn chế công bố, hỏi bí mật nhà nước trước khi nộp, và đếm thời gian khách đọc được toàn văn. Quy tắc nạp sẵn chưa xác minh với văn bản gốc, trường tự kiểm và sửa được.'),
    declareWebhookEvent('vn.edu.unilib.submission.public_period_met.v1', 'Toàn văn đủ thời gian công khai'),
    {
      provide: Restrictions,
      inject: [Database, ...OPTIONAL],
      useFactory: (db: Database, features: Features | null, notifier: Notifier | null) => new Restrictions(db, features ?? OFF, notifier ?? SILENT),
    },
    {
      provide: OpenPeriods,
      inject: [Database, ...OPTIONAL],
      useFactory: (db: Database, features: Features | null, notifier: Notifier | null) => new OpenPeriods(db, features ?? OFF, notifier ?? SILENT),
    },
    SubmissionTargets,
    {
      provide: UnitReviewers,
      inject: [Database, OPTIONAL[1]!],
      useFactory: (db: Database, notifier: Notifier | null) => new UnitReviewers(db, notifier ?? SILENT),
    },
    { provide: SimilarityGate, useFactory: () => new SimilarityGate() },
    {
      provide: Reprocessing,
      inject: [Database, TenantContext, Uploads],
      useFactory: (db: Database, tenants: TenantContext, uploads: Uploads) => new Reprocessing(db, tenants, uploads, storage('worker')),
    },
    {
      provide: Uploads,
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => new Uploads(db, tenants, storage('upload')),
    },
    {
      provide: Ingestion,
      inject: [Database, TenantContext, Policies],
      useFactory: (db: Database, tenants: TenantContext, policies: Policies) => {
        const { clamd, fileProcessor } = loadConfig();
        const processor = fileProcessor && new SandboxProcessor(fileProcessor);
        return new Ingestion(db, tenants, storage('worker'), new VirusScanner(clamd.host, clamd.port), policies, processor);
      },
    },
    {
      // Chỉ worker và lệnh vận hành chạy việc này (API không nạp KEK). Khoá bọc đọc từ secretsDir khi việc chạy.
      provide: PageRendering,
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => {
        const { fileProcessor, secretsDir } = loadConfig();
        return new PageRendering(db, tenants, storage('worker'), fileProcessor && new SandboxProcessor(fileProcessor), secretsDir);
      },
    },
    {
      provide: OnlineDocuments,
      inject: [Database, Policies, Uploads],
      useFactory: (db: Database, policies: Policies, uploads: Uploads) => new OnlineDocuments(db, policies, uploads),
    },
    {
      provide: Submissions,
      inject: [Database, Policies, Uploads, Addresses, Restrictions, OpenPeriods, UnitReviewers, SimilarityGate],
      useFactory: (db: Database, policies: Policies, uploads: Uploads, addresses: Addresses, restrictions: Restrictions, periods: OpenPeriods, reviewers: UnitReviewers, similarity: SimilarityGate) =>
        new Submissions(db, policies, uploads, addresses, restrictions, periods, reviewers, similarity),
    },
  ],
  exports: [Uploads, Ingestion, Reprocessing, PageRendering],
})
export class RepositoryModule {}
