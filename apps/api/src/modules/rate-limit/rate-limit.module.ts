import { Module, type OnApplicationShutdown, Inject } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { RateLimitAdminController } from './admin.controller.js';
import { Enforcer, LIMITER, RateLimitInterceptor } from './enforcer.js';
import { type Limiter, MemoryLimiter, ValkeyLimiter } from './limiter.js';
import { Policies } from './policy.js';

@Module({
  controllers: [RateLimitAdminController],
  providers: [
    { provide: LIMITER, useFactory: (): Limiter => { const { valkeyUrl } = loadConfig(); return valkeyUrl ? new ValkeyLimiter(valkeyUrl) : new MemoryLimiter(); } },
    { provide: Policies, inject: [Database, TenantContext], useFactory: (db: Database, context: TenantContext) => new Policies(db, context) },
    Enforcer,
    RateLimitInterceptor,
    { provide: APP_INTERCEPTOR, useExisting: RateLimitInterceptor },
  ],
  exports: [Enforcer],
})
export class RateLimitModule implements OnApplicationShutdown {
  constructor(@Inject(LIMITER) private readonly limiter: Limiter) {}

  onApplicationShutdown(): Promise<void> {
    return this.limiter.close();
  }
}
