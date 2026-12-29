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
import { LibrarySubmissionsController, SubmissionsController } from './submissions.controller.js';
import { Submissions } from './submissions.js';
import { SubmissionTargets, SubmissionTargetsController } from './targets.js';
import { Uploads } from './uploads.js';
import { VirusScanner } from './virus-scanner.js';
import { repositoryData } from './personal-data.js';

// Khoá S3 chỉ được đọc khi dùng tới: API chỉ cần khoá 'upload', worker chỉ cần khoá 'worker'.
const storage = (identity: 'upload' | 'worker') => {
  const { s3Endpoint, secretsDir } = loadConfig();
  return new ObjectStorage(s3Endpoint, secretsDir, identity);
};

@Module({
  imports: [AccessModule],
  controllers: [RepositoryController, SubmissionsController, LibrarySubmissionsController, SubmissionTargetsController],
  providers: [
    repositoryData,
    SubmissionTargets,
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
      inject: [Database, Policies, Uploads, Addresses],
      useFactory: (db: Database, policies: Policies, uploads: Uploads, addresses: Addresses) => new Submissions(db, policies, uploads, addresses),
    },
  ],
  exports: [Uploads, Ingestion, Reprocessing, PageRendering],
})
export class RepositoryModule {}
