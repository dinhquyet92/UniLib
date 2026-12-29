import { Body, Controller, Get, Inject, Module, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AnalyticsModule } from '../analytics/public.js';
import { CatalogModule, CatalogReader } from '../catalog/public.js';
import { DiscoveryModule, OpenSearch, SearchService } from '../discovery/public.js';
import { declareFeature, Features } from '../events/public/features.js';
import { Assistant } from './assistant.js';
import { Budget } from './budget.js';
import { ChunkIndexer } from './chunk-indexer.js';
import { FakeProvider } from './fake-provider.js';
import { AssistantCatalogingController } from './http/cataloging.controller.js';
import { AssistantCourses } from './http/courses.js';
import { Finder } from './http/find.js';
import { Throttle } from './metered.js';
import { AssistantReaderController } from './http/reader.controller.js';
import { CatalogSuggester } from './http/suggest.js';
import { AssistantProvider } from './public/provider.js';
import { FEATURE, Readiness } from './readiness.js';
import { Retriever } from './retriever.js';
import { assistantData } from './personal-data.js';

/** Hạn mức và tình trạng, cho người quản lý trợ lý AI. Không có đường nào xem ai hỏi gì, vì không lưu. */
@Controller('v1/assistant/settings')
@Access({ roles: ['assistant_admin'] })
class AssistantSettingsController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Readiness) private readonly ready: Readiness,
    @Inject(Budget) private readonly budget: Budget,
  ) {}

  @Get()
  async view() {
    const [documents] = await this.db.transaction((tx) => tx.query<{ eligible: number; indexed: number; failing: number }>(sql`
      SELECT (SELECT count(*)::int FROM assistant.eligible_object) AS eligible,
             count(*) FILTER (WHERE indexed_at IS NOT NULL)::int AS indexed, count(*) FILTER (WHERE problem IS NOT NULL)::int AS failing
        FROM assistant.document`));
    return {
      enabled: await this.ready.enabled(), provider: this.ready.provider?.name ?? null, searchReady: this.ready.search !== null,
      limits: await this.budget.limits(), spentToday: await this.budget.today(), documents,
    };
  }

  @Put()
  save(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.budget.save(body ?? {}, user.person!.id);
  }
}

/**
 * Chưa có nhà cung cấp thật: để trống ASSISTANT_PROVIDER thì trợ lý luôn tắt. Bản giả chỉ chạy trên máy phát triển, vì bạn đọc sẽ
 * tưởng câu trả lời của nó là thật.
 */
export function chooseProvider(name: string | undefined, development: boolean): AssistantProvider | null {
  if (!name) return null;
  if (name !== 'gia-lap') throw new Error(`ASSISTANT_PROVIDER "${name}" chưa được hỗ trợ`);
  if (!development) throw new Error('ASSISTANT_PROVIDER=gia-lap chỉ dùng trên máy phát triển (ALLOW_HTTP=1)');
  return new FakeProvider();
}

/** Trợ lý AI: nền (docs/dac-ta/assistant.md) và endpoint cho bạn đọc, biên mục (assistant-ung-dung.md, thư mục http/). */
@Module({
  imports: [AnalyticsModule, CatalogModule, DiscoveryModule],
  controllers: [AssistantSettingsController, AssistantReaderController, AssistantCatalogingController],
  providers: [
    assistantData,
    declareFeature(FEATURE, 'Trợ lý AI', 'Hỏi đáp trên học liệu của môn, có trích dẫn trang. Chỉ dùng tài liệu có giấy phép cho phép AI. Nội dung được gửi tới nhà cung cấp mô hình mà máy chủ đang cấu hình.'),
    { provide: AssistantProvider, useFactory: () => chooseProvider(process.env.ASSISTANT_PROVIDER, loadConfig().allowHttp) },
    {
      provide: Readiness, inject: [Features, AssistantProvider],
      useFactory: (features: Features, provider: AssistantProvider | null) => {
        const { openSearchUrl } = loadConfig();
        return new Readiness(features, provider, openSearchUrl ? new OpenSearch(openSearchUrl) : null);
      },
    },
    { provide: Budget, inject: [Database], useFactory: (db: Database) => new Budget(db) },
    {
      provide: Retriever, inject: [Database, TenantContext, Readiness, Budget],
      useFactory: (...args: ConstructorParameters<typeof Retriever>) => new Retriever(...args),
    },
    {
      provide: Assistant, inject: [Database, Readiness, Retriever, Budget],
      useFactory: (...args: ConstructorParameters<typeof Assistant>) => new Assistant(...args),
    },
    {
      provide: ChunkIndexer, inject: [Database, TenantContext, Readiness, Budget],
      useFactory: (...args: ConstructorParameters<typeof ChunkIndexer>) => new ChunkIndexer(...args),
    },
    { provide: AssistantCourses, inject: [Database], useFactory: (db: Database) => new AssistantCourses(db) },
    { provide: Throttle, useFactory: () => new Throttle() },
    {
      provide: Finder, inject: [Readiness, Budget, SearchService, CatalogReader],
      useFactory: (...args: ConstructorParameters<typeof Finder>) => new Finder(...args),
    },
    {
      provide: CatalogSuggester, inject: [Database, Readiness, Budget],
      useFactory: (...args: ConstructorParameters<typeof CatalogSuggester>) => new CatalogSuggester(...args),
    },
  ],
  exports: [Assistant, AssistantProvider, Budget, Retriever],
})
export class AssistantModule {}
