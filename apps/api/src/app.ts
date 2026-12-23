import 'reflect-metadata';
import { Controller, Get, Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { AuthModule } from './auth/auth.module.js';
import { Access } from './auth/public.js';
import { BrandModule } from './modules/brand/brand.module.js';
import { CatalogModule } from './modules/catalog/public.js';
import { DiscoveryModule } from './modules/discovery/public.js';
import { IntegrationModule } from './modules/integration/integration.module.js';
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

@Module({ imports: [TenancyModule, AuthModule, BrandModule, CatalogModule, DiscoveryModule, IntegrationModule], controllers: [HealthController] })
export class AppModule {}

/** Dùng chung cho main.ts và bài thử, để bài thử chạy đúng cấu hình thật. */
export async function createApp(root: Type = AppModule): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    root,
    new FastifyAdapter({ trustProxy: false }), // không tin X-Forwarded-Host
    { logger: ['error', 'warn'], abortOnError: false },
  );
  registerTenantHooks(
    app.getHttpAdapter().getInstance() as unknown as FastifyInstance,
    app.get(TenantDirectory),
    app.get(TenantContext),
  );
  app.enableShutdownHooks();
  return app;
}
