import 'reflect-metadata';
import { Controller, Get, Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { AuthModule } from './auth/auth.module.js';
import { Access } from './auth/public.js';
import { AccountsModule } from './modules/accounts/public.js';
import { BrandModule } from './modules/brand/brand.module.js';
import { CatalogModule } from './modules/catalog/public.js';
import { CourseModule } from './modules/course/public.js';
import { CirculationDeskModule } from './modules/circulation/public.js';
import { DiscoveryModule } from './modules/discovery/public.js';
import { EngagementModule } from './modules/engagement/public.js';
import { FulltextModule } from './modules/fulltext/public.js';
import { IntegrationModule } from './modules/integration/integration.module.js';
import { RepositoryModule } from './modules/repository/public.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { TenantAdminModule } from './modules/tenant-admin/public.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantContext } from './tenancy/tenant-context.js';
import { TenantDirectory } from './tenancy/tenant-directory.js';
import { registerTenantHooks } from './tenancy/tenant-hooks.js';

@Controller('healthz')
class HealthController {
  @Get()
  @Access('public')
  check() {
    return { status: 'ok' };
  }
}

@Module({ imports: [TenancyModule, AuthModule, AccountsModule, BrandModule, CatalogModule, CirculationDeskModule, CourseModule, DiscoveryModule, EngagementModule, FulltextModule, IntegrationModule, RepositoryModule, SettingsModule, TenantAdminModule], controllers: [HealthController] })
export class AppModule {}

/** Dùng chung cho main.ts và bài thử, để bài thử chạy đúng cấu hình thật. */
export async function createApp(root: Type = AppModule): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    root,
    new FastifyAdapter({ trustProxy: false }), // không tin X-Forwarded-Host
    { logger: ['error', 'warn'], abortOnError: false },
  );
  // Tệp MARC (modules/catalog) và từng phần 8 MB của tệp PDF (modules/repository) gửi thẳng trong thân yêu cầu. JSON vẫn giữ trần 1 MB mặc định.
  app.useBodyParser('application/octet-stream', { bodyLimit: 10 * 1024 * 1024 });
  registerTenantHooks(
    app.getHttpAdapter().getInstance() as unknown as FastifyInstance,
    app.get(TenantDirectory),
    app.get(TenantContext),
  );
  app.enableShutdownHooks();
  return app;
}
