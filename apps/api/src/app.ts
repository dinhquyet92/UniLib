import 'reflect-metadata';
import { Controller, Get, Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { AuthModule } from './auth/auth.module.js';
import { loadConfig } from './config.js';
import { Access } from './auth/public.js';
import { Enforcer } from './modules/rate-limit/public.js';
import { ProblemFilter } from './http/problem.js';
import { ClientIp } from './http/client-ip.js';
import { registerRequestContext } from './http/request-context.js';
import { registerSurfaceHooks } from './http/trace.js';
import { RolesModule } from './auth/roles.js';
import { MANIFESTS } from './modules.generated.js';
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

// Module nghiệp vụ tự khai ở modules/<tên>/manifest.ts, không thêm vào đây.
const modules = Object.values(MANIFESTS);

@Module({
  imports: [TenancyModule, RolesModule.with(modules.map(({ roles }) => roles ?? {})), AuthModule, ...modules.map((manifest) => manifest.default)],
  controllers: [HealthController],
})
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
  const fastify = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
  registerSurfaceHooks(fastify, { hsts: loadConfig().hsts }); // trước hook nhận trường để lỗi 404 cũng có traceId
  app.useGlobalFilters(new ProblemFilter());
  registerTenantHooks(
    app.getHttpAdapter().getInstance() as unknown as FastifyInstance,
    app.get(TenantDirectory),
    app.get(TenantContext),
  );
  registerRequestContext(fastify, new ClientIp(loadConfig().trustedProxies)); // IP cho nhật ký audit
  // Giới hạn tốc độ lớp 1: sau hook nhận trường. Gốc thử không có module này thì bỏ qua.
  let enforcer: Enforcer | null = null;
  try {
    enforcer = app.get(Enforcer, { strict: false });
  } catch {
    // gốc thử không có RateLimitModule
  }
  enforcer?.register(fastify);
  app.enableShutdownHooks();
  return app;
}
