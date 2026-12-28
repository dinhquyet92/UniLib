import { type CallHandler, Controller, type ExecutionContext, Get, Header, Inject, Injectable, type NestInterceptor, Module, type OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR, ModulesContainer, Reflector } from '@nestjs/core';
import type { FastifyReply } from 'fastify';
import { Access } from '../../auth/public.js';
import { WebhookEvent } from '../events/public/webhooks.js';
import { buildSpec, type Controllers } from './builder.js';
import { DEPRECATED, type DeprecatedSpec } from './decorators.js';
import { renderDocs } from './docs.js';
import { release } from './release.js';

@Injectable()
export class SpecHolder implements OnModuleInit {
  private built: Record<string, unknown> | undefined;

  constructor(@Inject(ModulesContainer) private readonly modules: ModulesContainer) {}

  /** Dựng ngay lúc khởi động: khai sai (trùng tuyến, hạn ngừng quá ngắn) thì API không chạy. */
  onModuleInit(): void {
    this.spec();
  }

  spec(): Record<string, unknown> {
    if (!this.built) {
      const found: { classes: Controllers['classes'][number][]; webhookEvents: WebhookEvent[] } = { classes: [], webhookEvents: [] };
      for (const module of this.modules.values()) {
        for (const wrapper of module.controllers.values()) if (wrapper.metatype) found.classes.push(wrapper.metatype as Controllers['classes'][number]);
        for (const wrapper of module.providers.values()) if (wrapper.instance instanceof WebhookEvent) found.webhookEvents.push(wrapper.instance);
      }
      this.built = buildSpec(found, release());
    }
    return this.built;
  }
}

@Controller('v1')
class OpenApiController {
  constructor(@Inject(SpecHolder) private readonly holder: SpecHolder) {}

  @Get('openapi.json')
  @Access('public')
  @Header('cache-control', 'public, max-age=300')
  spec() {
    return this.holder.spec();
  }

  @Get('docs')
  @Access('public')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'public, max-age=300')
  @Header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  docs() {
    return renderDocs(this.holder.spec());
  }
}

/** Đặt Deprecation (RFC 9745), Sunset (RFC 8594) và Link cho tuyến gắn @Deprecated. */
@Injectable()
export class DeprecationHeaders implements NestInterceptor {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const spec = this.reflector.get<DeprecatedSpec | undefined>(DEPRECATED, context.getHandler());
    if (spec) {
      const reply = context.switchToHttp().getResponse<FastifyReply>();
      reply.header('deprecation', `@${Math.floor(Date.parse(`${spec.since}T00:00:00Z`) / 1000)}`);
      reply.header('sunset', new Date(`${spec.sunset}T00:00:00Z`).toUTCString());
      reply.header('link', `<${spec.link}>; rel="deprecation"`);
    }
    return next.handle();
  }
}

@Module({
  controllers: [OpenApiController],
  providers: [SpecHolder, { provide: APP_INTERCEPTOR, useClass: DeprecationHeaders }],
  exports: [SpecHolder],
})
export class OpenApiModule {}
