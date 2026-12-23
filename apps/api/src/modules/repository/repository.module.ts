import { Module } from '@nestjs/common';
import { ObjectStorage } from '@unilib/storage';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { Ingestion } from './ingestion.js';
import { VirusScanner } from './virus-scanner.js';

@Module({
  providers: [
    {
      provide: Ingestion,
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => {
        const { s3Endpoint, secretsDir, clamd } = loadConfig();
        const storage = (identity: 'upload' | 'worker') => new ObjectStorage(s3Endpoint, secretsDir, identity);
        return new Ingestion(
          db, tenants, { upload: storage('upload'), worker: storage('worker') }, new VirusScanner(clamd.host, clamd.port),
        );
      },
    },
  ],
  exports: [Ingestion],
})
export class RepositoryModule {}
