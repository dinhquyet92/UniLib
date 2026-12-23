import { Controller, Get, Header, Inject, Module } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { TenantContext } from '../../tenancy/tenant-context.js';

/** Giao diện UniLib đã cài. Chỉ liệt kê cái chạy được; thêm khi có (REST kiểu DSpace, OAI-PMH, webhook). Đường dẫn tương đối so với tên miền đã gọi. */
export const INTERFACES = {
  api: { version: 'v1', path: '/v1' },
  search: { path: '/v1/search', params: ['q', 'kind', 'period', 'lang', 'ready', 'sort', 'page'] },
} as const;

@Controller('.well-known')
class WellKnownController {
  constructor(@Inject(TenantContext) private readonly tenants: TenantContext) {}

  /** Cho LMS và hệ thống khác tự phát hiện giao diện thay vì gõ tay từng địa chỉ. Công khai, không có dữ liệu người dùng. */
  @Get('unilib')
  @Access('public')
  @Header('cache-control', 'public, max-age=300')
  discover() {
    return { name: 'UniLib', version: '1.0', tenant: this.tenants.require().slug, interfaces: INTERFACES };
  }
}

@Module({ controllers: [WellKnownController] })
export class IntegrationModule {}
