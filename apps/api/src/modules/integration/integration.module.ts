import { Controller, Get, Header, Inject, Module } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AccessModule } from '../access/public.js';
import { PublicApi, release } from '../openapi/public.js';
import { CatalogModule } from '../catalog/public.js';
import { DiscoveryModule } from '../discovery/public.js';
import { Database } from '../../database/database.js';
import { Browse } from '../catalog/public/browse.js';
import { DspaceCollectionsController } from './dspace-collections.controller.js';
import { DspaceController } from './dspace.controller.js';
import { OaiController } from './oai.controller.js';
import { SiteReader } from './site.js';

/** Giao diện UniLib đã cài. Chỉ liệt kê cái chạy được; thêm khi có (webhook). Đường dẫn tương đối so với tên miền đã gọi. */
export const INTERFACES = {
  api: { version: 'v1', path: '/v1' },
  search: { path: '/v1/search', params: ['q', 'kind', 'period', 'lang', 'ready', 'sort', 'page'] },
  openapi: { path: '/v1/openapi.json' },
  webhook: { path: '/v1/webhooks' },
} as const;

/** Hợp đồng với LMS: chỉ đổi khi có giao diện không tương thích ngược. Bản phát hành nằm ở `release`. */
export const WELL_KNOWN_VERSION = '1.0';

@Controller('.well-known')
class WellKnownController {
  constructor(
    @Inject(TenantContext) private readonly tenants: TenantContext,
    @Inject(SiteReader) private readonly sites: SiteReader,
  ) {}

  /** Cho LMS và hệ thống khác tự phát hiện giao diện thay vì gõ tay từng địa chỉ. Công khai, không có dữ liệu người dùng. */
  @Get('unilib')
  @Access('public')
  @PublicApi({
    summary: 'Tự phát hiện các giao diện của thư viện', tag: 'Khám phá',
    description: 'Công khai, không có dữ liệu người dùng. Mọi `path` bắt đầu bằng `/` và tính theo tên miền đã gọi.',
    response: { description: 'Danh sách giao diện đã cài', schema: { type: 'object', required: ['name', 'version', 'tenant', 'interfaces'], properties: { name: { const: 'UniLib' }, version: { type: 'string' }, release: { type: 'string' }, tenant: { type: 'string' }, interfaces: { type: 'object', additionalProperties: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' }, version: { type: 'string' } }, additionalProperties: true } } } } },
  })
  @Header('cache-control', 'public, max-age=300')
  async discover() {
    const site = await this.sites.find();
    return {
      name: 'UniLib', version: WELL_KNOWN_VERSION, release: release(), tenant: this.tenants.require().slug,
      interfaces: {
        ...INTERFACES,
        // Hai giao diện này ở tên miền kho, nên kèm địa chỉ đầy đủ.
        ...(site && {
          dspace: { version: '7', path: '/server/api', url: `${site.server}/api` },
          oai: { version: '2.0', path: '/server/oai/request', url: `${site.server}/oai/request`, metadataPrefixes: ['oai_dc', 'oai_openaire'] },
        }),
      },
    };
  }
}

@Module({
  imports: [AccessModule, CatalogModule, DiscoveryModule],
  controllers: [WellKnownController, DspaceController, DspaceCollectionsController, OaiController],
  providers: [SiteReader, { provide: Browse, inject: [Database], useFactory: (db: Database) => new Browse(db) }],
})
export class IntegrationModule {}
