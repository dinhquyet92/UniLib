import { Inject, Module, type OnModuleInit, RequestMethod } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { loadConfig } from '../config.js';
import { Database } from '../database/database.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { AccessGuard } from './access.guard.js';
import { ACCESS_RULE } from './access.js';
import { Accounts } from './accounts.js';
import { AuthController } from './auth.controller.js';
import { MachineClients } from './machine-token.js';
import { OidcSettingsReader } from './oidc-settings.js';
import { TokenVerifier } from './token-verifier.js';

@Module({
  imports: [DiscoveryModule],
  controllers: [AuthController],
  providers: [
    { provide: Accounts, inject: [Database], useFactory: (db: Database) => new Accounts(db) },
    { provide: MachineClients, inject: [Database], useFactory: (db: Database) => new MachineClients(db) },
    { provide: TokenVerifier, useFactory: () => new TokenVerifier(loadConfig().allowHttp) },
    {
      provide: OidcSettingsReader,
      inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) =>
        new OidcSettingsReader(db, tenants, loadConfig().allowHttp),
    },
    {
      provide: APP_GUARD,
      inject: [Reflector, OidcSettingsReader, TokenVerifier, Accounts, TenantContext, MachineClients],
      useFactory: (...args: [Reflector, OidcSettingsReader, TokenVerifier, Accounts, TenantContext, MachineClients]) =>
        new AccessGuard(...args, loadConfig().mediaGatewayKey, loadConfig().stepUp),
    },
  ],
})
export class AuthModule implements OnModuleInit {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  /** Endpoint quên khai báo quyền bị chặn lúc chạy; dừng ngay lúc khởi động để thấy sớm. */
  onModuleInit(): void {
    const missing = this.discovery.getControllers().flatMap(({ instance, metatype }) => {
      if (!instance || !metatype) return [];
      const prototype = Object.getPrototypeOf(instance);
      return this.scanner
        .getAllMethodNames(prototype)
        .filter((name) => Reflect.getMetadata('method', prototype[name]) in RequestMethod)
        .filter((name) => !this.reflector.getAllAndOverride(ACCESS_RULE, [prototype[name], metatype]))
        .map((name) => `${metatype.name}.${name}`);
    });
    if (missing.length) throw new Error(`Endpoint chưa khai báo @Access: ${missing.join(', ')}`);
  }
}
