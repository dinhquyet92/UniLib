import { Module } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { ClientIp } from '../../http/client-ip.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { MediaController } from './media.controller.js';
import { OnlineAccess } from './online-access.js';
import { Policies } from './policies.js';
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
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => new ReadSessions(db, tenants, loadConfig()),
    },
  ],
  exports: [OnlineAccess, Policies, ReadSessions],
})
export class AccessModule {}
