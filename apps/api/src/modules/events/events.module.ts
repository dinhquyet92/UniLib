import { Body, Controller, Get, Global, Inject, Module, NotFoundException, type OnModuleInit, Param, Put } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { audit, invalid } from '../catalog/public.js';
import { consumerOf } from './public/consumer.js';
import { FeatureFlag, Features } from './public/features.js';
import { WebhookEvent } from './public/webhooks.js';
import { Relay } from './relay.js';
import { WebhookController, WEBHOOK_EVENTS } from './webhook.controller.js';
import { WebhookKeys } from './webhook-keys.js';
import { WebhookSender } from './webhook-sender.js';
import { Webhooks } from './webhooks.js';

/** Bật tắt tính năng của trường. */
@Controller('v1/tenant-admin/features')
@Access({ roles: ['tenant_admin'] })
class FeaturesController {
  constructor(
    @Inject(Features) private readonly features: Features,
    @Inject(Database) private readonly db: Database,
  ) {}

  @Get()
  async list() {
    return { features: await this.features.list() };
  }

  @Put(':key')
  async set(@Param('key') key: string, @Body() body: { enabled?: unknown } | undefined, @CurrentUser() user: Principal) {
    const enabled = body?.enabled;
    if (!this.features.has(key)) throw new NotFoundException();
    if (typeof enabled !== 'boolean') throw invalid({ enabled: 'Hãy chọn bật hoặc tắt' });
    const by = user.person!.id;
    await this.db.transaction(async (tx) => {
      if (await this.features.set(tx, key, enabled, by)) await audit(tx, by, 'platform.feature.updated', key, { enabled });
    });
    return { key, enabled };
  }
}

/** Giao sự kiện nghiệp vụ, webhook và cờ tính năng theo trường (docs/dac-ta/events.md). Module nào cũng dùng được Features. */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [FeaturesController, WebhookController],
  providers: [
    { provide: Features, inject: [Database], useFactory: (db: Database) => new Features(db) },
    { provide: Relay, inject: [Database], useFactory: (db: Database) => new Relay(db) },
    ...WEBHOOK_EVENTS,
    { provide: WebhookKeys, inject: [TenantContext], useFactory: (tenants: TenantContext) => new WebhookKeys(loadConfig().secretsDir, tenants) },
    { provide: Webhooks, inject: [Database, WebhookKeys], useFactory: (db: Database, keys: WebhookKeys) => new Webhooks(db, keys, loadConfig().allowHttp) },
    {
      provide: WebhookSender, inject: [Database, WebhookKeys, TenantContext],
      useFactory: (db: Database, keys: WebhookKeys, tenants: TenantContext) => new WebhookSender(db, keys, tenants, loadConfig().allowHttp),
    },
  ],
  exports: [Features],
})
export class EventsModule implements OnModuleInit {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(Features) private readonly features: Features,
    @Inject(Relay) private readonly relay: Relay,
    @Inject(Webhooks) private readonly webhooks: Webhooks,
  ) {}

  /** Tìm mọi @EventConsumer, declareFeature() và declareWebhookEvent() trong ứng dụng. Trùng tên thì không khởi động. */
  onModuleInit(): void {
    const instances = new Set(this.discovery.getProviders().map(({ instance }) => instance as unknown));
    for (const instance of instances) {
      if (typeof instance !== 'object' || instance === null) continue;
      if (instance instanceof FeatureFlag) this.features.register(instance);
      if (instance instanceof WebhookEvent) this.webhooks.register(instance);
      const prototype = Object.getPrototypeOf(instance);
      for (const name of this.scanner.getAllMethodNames(prototype)) {
        const consumer = consumerOf(instance, prototype[name]);
        if (consumer) this.relay.register(consumer);
      }
    }
  }
}
