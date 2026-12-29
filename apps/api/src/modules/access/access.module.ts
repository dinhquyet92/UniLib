import { Module } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { declareFeature, Features } from '../events/public/features.js';
import { Analytics } from '../analytics/public/record.js';
import { UsageModule, UsageSink } from '../analytics/public/usage.js';
import { declareTemplate, Notifier } from '../notification/public/notify.js';
import { ClientIp } from '../../http/client-ip.js';
import { Addresses } from '../../tenancy/addresses.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { DevicesController, ReaderDevicesAdminController } from './devices.controller.js';
import { FEATURE, NOTICE, ReaderDevices } from './devices.js';
import { ExceptionsController } from './exceptions.controller.js';
import { Exceptions } from './exceptions.js';
import { CopyGrantController } from './copy-grant.controller.js';
import { MediaController } from './media.controller.js';
import { OnlineAccess } from './online-access.js';
import { Policies } from './policies.js';
import { PublicFiles } from './public-files.js';
import { ReadSessions } from './read-sessions.js';
import { CopyAccess } from './public/copy.js';
import { AccessStatus } from './public/rights.js';
import { accessPersonalData } from './personal-data.js';
import { ReadingController } from './reading.controller.js';

const CHANGES: Record<string, { vi: string; en: string }> = {
  added: { vi: 'đã thêm một thiết bị', en: 'a device was added' },
  removed: { vi: 'đã gỡ một thiết bị', en: 'a device was removed' },
  primary: { vi: 'đã đổi thiết bị chính', en: 'the main device was changed' },
  reset: { vi: 'đã yêu cầu đặt lại thiết bị', en: 'a device reset was requested' },
};

const OFF = { isOn: async () => false } as unknown as Features;
const SILENT = { send: async () => undefined };

@Module({
  imports: [UsageModule],
  controllers: [ReadingController, MediaController, CopyGrantController, DevicesController, ReaderDevicesAdminController, ExceptionsController],
  providers: [
    // Chỉ ghi số đếm; không import AnalyticsModule vì module đó gọi ngược vào đây (vòng import).
    Analytics,
    accessPersonalData,
    declareFeature(FEATURE, 'Đọc offline', 'Cho bạn đọc lưu đệm mã hoá trang đã đọc trên tối đa vài thiết bị đã đăng ký, chỉ với tài liệu được phép. Nên thử trên điện thoại thật trước khi mở cho bạn đọc.'),
    declareTemplate({
      key: NOTICE, label: 'Thay đổi thiết bị đọc offline', about: 'Gửi khi bạn đọc thêm, gỡ, đổi thiết bị chính hoặc yêu cầu đặt lại thiết bị đọc offline.',
      vars: { viec: 'Việc vừa xảy ra', may: 'Tên thiết bị' },
      wording: {
        vi: { subject: 'Thiết bị đọc offline của bạn có thay đổi', body: 'Chào bạn,\n\nTài khoản của bạn vừa có thay đổi: {{viec}} ({{may}}). Nếu không phải bạn làm, hãy mở trang thiết bị để gỡ máy lạ hoặc huỷ yêu cầu đặt lại.\n\nMở tại: {{lien_ket}}' },
        en: { subject: 'Your offline reading devices changed', body: 'Hello,\n\nYour account just changed: {{viec}} ({{may}}). If this was not you, open the devices page to remove the unknown device or cancel the reset.\n\nOpen it at: {{lien_ket}}' },
      },
      fill: (items, lang) => {
        const last = items.at(-1) ?? {};
        return { viec: CHANGES[String(last.what)]?.[lang] ?? String(last.what ?? ''), may: String(last.name ?? '') };
      },
      path: () => '/tai-khoan#thiet-bi',
      sample: [{ what: 'added', name: 'Laptop' }],
    }),
    {
      provide: ReaderDevices,
      // Lệnh phụ (ingest, render-pages...) chỉ nạp RepositoryModule, không có cờ và thông báo: coi như tính năng tắt.
      inject: [Database, { token: Features, optional: true }, { token: Notifier, optional: true }],
      useFactory: (db: Database, features: Features | null, notifier: Notifier | null) =>
        new ReaderDevices(db, features ?? OFF, notifier ?? (SILENT as unknown as Notifier), loadConfig().offline),
    },
    AccessStatus,
    Exceptions,
    {
      provide: CopyAccess,
      inject: [Database, TenantContext, Addresses, { token: Features, optional: true }],
      useFactory: (db: Database, tenants: TenantContext, addresses: Addresses, features: Features | null) =>
        new CopyAccess(db, tenants, addresses, features ?? OFF),
    },
    OnlineAccess,
    Policies,
    { provide: ClientIp, useFactory: () => new ClientIp(loadConfig().trustedProxies) },
    {
      provide: ReadSessions,
      inject: [Database, TenantContext, Addresses, { token: Features, optional: true }, ReaderDevices, UsageSink],
      useFactory: (db: Database, tenants: TenantContext, addresses: Addresses, features: Features | null, devices: ReaderDevices, usage: UsageSink) =>
        new ReadSessions(db, tenants, addresses, loadConfig(), features ?? OFF, devices, usage),
    },
    {
      provide: PublicFiles,
      inject: [Database, TenantContext, UsageSink],
      useFactory: (db: Database, tenants: TenantContext, usage: UsageSink) => new PublicFiles(db, tenants, usage),
    },
  ],
  exports: [AccessStatus, CopyAccess, OnlineAccess, Policies, PublicFiles, ReadSessions, ReaderDevices],
})
export class AccessModule {}
