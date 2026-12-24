import { Module } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AccessModule, OnlineAccess } from '../access/public.js';
import { CatalogModule, CatalogReader } from '../catalog/public.js';
import { CirculationModule, ItemStates } from '../circulation/public.js';
import { SearchExtensions } from './extensions.js';
import { Indexer } from './indexer.js';
import { OpenSearch } from './opensearch.js';
import { SearchLog } from './search-log.js';
import { SearchController } from './search.controller.js';
import { SearchService } from './search.service.js';

const OPENSEARCH = Symbol('OPENSEARCH');

@Module({
  imports: [AccessModule, CatalogModule, CirculationModule],
  controllers: [SearchController],
  providers: [
    {
      provide: OPENSEARCH,
      useFactory: () => {
        const { openSearchUrl } = loadConfig();
        return openSearchUrl ? new OpenSearch(openSearchUrl) : null;
      },
    },
    { provide: SearchExtensions, useFactory: () => new SearchExtensions() }, // mỗi ứng dụng một chỗ cắm riêng
    { provide: SearchLog, inject: [Database], useFactory: (db: Database) => new SearchLog(db) },
    {
      provide: SearchService,
      inject: [TenantContext, CatalogReader, OnlineAccess, ItemStates, OPENSEARCH, SearchExtensions, SearchLog],
      useFactory: (...args: ConstructorParameters<typeof SearchService>) => new SearchService(...args),
    },
    {
      provide: Indexer,
      inject: [Database, TenantContext, CatalogReader, OnlineAccess, OPENSEARCH],
      useFactory: (...[db, tenants, catalog, online, search]: [Database, TenantContext, CatalogReader, OnlineAccess, OpenSearch | null]) =>
        search && new Indexer(db, tenants, catalog, online, search),
    },
  ],
  exports: [Indexer, SearchService, SearchExtensions],
})
export class DiscoveryModule {}
