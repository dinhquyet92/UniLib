import { Global, Inject, Module, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Pool } from 'pg';
import { loadConfig } from '../config.js';
import { Database } from '../database/database.js';
import { assertSafeRole, createPool } from '../database/pool.js';
import { Addresses } from './addresses.js';
import { AuditPartitions } from './audit-partitions.js';
import { TenantContext } from './tenant-context.js';
import { TenantDirectory } from './tenant-directory.js';
import { TenantRunner } from './tenant-runner.js';

// Không export: mã nghiệp vụ chỉ lấy được Database, không lấy được kết nối trần.
const POOL = Symbol('POOL');

@Global()
@Module({
  providers: [
    { provide: POOL, useFactory: () => createPool(loadConfig().database) },
    { provide: TenantContext, useFactory: () => new TenantContext() },
    { provide: TenantDirectory, inject: [POOL], useFactory: (pool: Pool) => new TenantDirectory(pool) },
    { provide: AuditPartitions, inject: [POOL], useFactory: (pool: Pool) => new AuditPartitions(pool) },
    {
      provide: TenantRunner,
      inject: [TenantDirectory, TenantContext],
      useFactory: (directory: TenantDirectory, context: TenantContext) => new TenantRunner(directory, context),
    },
    {
      provide: Database,
      inject: [POOL, TenantContext],
      useFactory: (pool: Pool, context: TenantContext) => new Database(pool, context),
    },
    { provide: Addresses, inject: [Database], useFactory: (db: Database) => new Addresses(db, loadConfig()) },
  ],
  exports: [Addresses, AuditPartitions, Database, TenantContext, TenantDirectory, TenantRunner],
})
export class TenancyModule implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: Pool) {}

  onModuleInit(): Promise<void> {
    return assertSafeRole(this.pool);
  }

  onApplicationShutdown(): Promise<void> {
    return this.pool.end();
  }
}
