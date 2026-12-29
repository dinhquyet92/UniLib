import { Body, Controller, Delete, Get, Global, Inject, Module, NotFoundException, type OnModuleInit, Param, Put } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { Addresses } from '../../tenancy/addresses.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { declareFeature, Features } from '../events/public/features.js';
import { NoticeConsumers } from './consumers.js';
import { MailServers } from './mail-server.js';
import { Mailer } from './mailer.js';
import { declareTemplate, FEATURE, Notifier, Template } from './public/notify.js';
import { isLang, NotificationSettings } from './settings.js';
import { TEMPLATES } from './templates.js';
import { notificationData } from './personal-data.js';

type Raw = Record<string, unknown>;
const MANAGER = { roles: ['notification_admin'] } as const;

@Controller('v1/notifications')
class NotificationController {
  constructor(
    @Inject(NotificationSettings) private readonly settings: NotificationSettings,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  @Get('preference')
  @Access('member')
  preference(@CurrentUser() user: Principal) {
    return this.settings.preference(user.person!.id);
  }

  @Put('preference')
  @Access('member')
  savePreference(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.settings.savePreference(user.person!.id, body ?? {});
  }

  @Get('status')
  @Access(MANAGER)
  status() {
    return this.settings.status();
  }

  @Get('templates')
  @Access(MANAGER)
  async templates() {
    return { templates: await this.settings.templates() };
  }

  @Put('templates/:key/:lang')
  @Access(MANAGER)
  save(@Param('key') key: string, @Param('lang') lang: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.settings.saveTemplate(...this.find(key, lang), body ?? {}, user.person!.id);
  }

  @Delete('templates/:key/:lang')
  @Access(MANAGER)
  reset(@Param('key') key: string, @Param('lang') lang: string, @CurrentUser() user: Principal) {
    return this.settings.resetTemplate(...this.find(key, lang), user.person!.id);
  }

  private find(key: string, lang: string) {
    const info = this.notifier.template(key);
    if (!info || !isLang(lang)) throw new NotFoundException();
    return [info, lang] as const;
  }
}

/** Thông báo cho bạn đọc (docs/dac-ta/notification.md). Module nào cũng dùng được Notifier. */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [NotificationController],
  providers: [
    notificationData,
    declareFeature(FEATURE, 'Thông báo qua email', 'Gửi email cho bạn đọc khi sách sắp đến hạn, quá hạn, sách đặt trước đã về và luận văn đổi trạng thái. Cần có máy chủ thư của trường.'),
    ...TEMPLATES.map(declareTemplate),
    NoticeConsumers,
    { provide: Notifier, inject: [Database, Features], useFactory: (db: Database, features: Features) => new Notifier(db, features) },
    {
      provide: MailServers, inject: [Database, TenantContext],
      useFactory: (db: Database, tenants: TenantContext) => new MailServers(db, tenants, loadConfig().secretsDir, loadConfig().allowHttp),
    },
    {
      provide: Mailer, inject: [Database, Features, Notifier, MailServers, Addresses],
      useFactory: (...args: ConstructorParameters<typeof Mailer>) => new Mailer(...args),
    },
    {
      provide: NotificationSettings, inject: [Database, Notifier, Features, MailServers, Mailer],
      useFactory: (...args: ConstructorParameters<typeof NotificationSettings>) => new NotificationSettings(...args),
    },
  ],
  exports: [Notifier],
})
export class NotificationModule implements OnModuleInit {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  /** Tìm mọi declareTemplate() trong ứng dụng. Trùng khoá thì không khởi động. */
  onModuleInit(): void {
    for (const { instance } of this.discovery.getProviders()) if (instance instanceof Template) this.notifier.register(instance);
  }
}
