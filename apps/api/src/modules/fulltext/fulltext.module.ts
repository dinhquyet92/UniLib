import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { ClientIp } from '../../http/client-ip.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AccessModule, OnlineAccess } from '../access/public.js';
import { DiscoveryModule, OpenSearch, SearchExtensions } from '../discovery/public.js';
import { FulltextController } from './fulltext.controller.js';
import { PageIndexer } from './page-indexer.js';
import { TextSearch } from './text-search.js';

const OPENSEARCH = Symbol('FULLTEXT_OPENSEARCH');

/** Tìm trong toàn văn (docs/13). Không có OpenSearch thì chỉ còn tìm trong trình đọc. */
@Module({
  imports: [AccessModule, DiscoveryModule],
  controllers: [FulltextController],
  providers: [
    { provide: OPENSEARCH, useFactory: () => (loadConfig().openSearchUrl ? new OpenSearch(loadConfig().openSearchUrl as string) : null) },
    { provide: ClientIp, useFactory: () => new ClientIp(loadConfig().trustedProxies) },
    {
      provide: TextSearch,
      inject: [Database, TenantContext, OnlineAccess, OPENSEARCH],
      // Không có OpenSearch vẫn tạo được: inFile chỉ dùng PostgreSQL, match không bao giờ được gọi.
      useFactory: (db: Database, tenants: TenantContext, online: OnlineAccess, search: OpenSearch | null) =>
        new TextSearch(db, tenants, online, search as OpenSearch),
    },
    {
      provide: PageIndexer,
      inject: [Database, TenantContext, OPENSEARCH],
      useFactory: (db: Database, tenants: TenantContext, search: OpenSearch | null) => search && new PageIndexer(db, tenants, search),
    },
    { provide: 'FULLTEXT_SEARCH_AVAILABLE', inject: [OPENSEARCH], useFactory: (search: OpenSearch | null) => search !== null },
  ],
  exports: [PageIndexer, TextSearch],
})
export class FulltextModule implements OnModuleInit {
  constructor(
    @Inject(SearchExtensions) private readonly extensions: SearchExtensions,
    @Inject(TextSearch) private readonly search: TextSearch,
    @Inject('FULLTEXT_SEARCH_AVAILABLE') private readonly available: boolean,
  ) {}

  onModuleInit(): void {
    if (this.available) this.extensions.use(this.search);
  }
}
