import { Module } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { ClientIp } from '../../http/client-ip.js';
import { Addresses } from '../../tenancy/addresses.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { MediaController } from './media.controller.js';
import { OnlineAccess } from './online-access.js';
import { Policies } from './policies.js';
import { PublicFiles } from './public-files.js';
import { ReadSessions } from './read-sessions.js';
import { ReadingController } from './reading.controller.js';

@Module({
  controllers: [ReadingController, MediaController],
  providers: [
    OnlineAccess,
    Policies,
    { provide: ClientIp, useFactory: () => new ClientIp(loadConfig().trustedProxies) },
    {
      provide: ReadSessions,
      inject: [Database, TenantContext, Addresses],
      useFactory: (db: Database, tenants: TenantContext, addresses: Addresses) => new ReadSessions(db, tenants, addresses, loadConfig()),
    },
    {
      provide: PublicFiles,
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => new PublicFiles(db, tenants),
    },
  ],
  exports: [OnlineAccess, Policies, PublicFiles, ReadSessions],
})
export class AccessModule {}
