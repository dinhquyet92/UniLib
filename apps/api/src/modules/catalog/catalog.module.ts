import { Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { Addresses } from '../../tenancy/addresses.js';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { AccessModule, OnlineAccess } from '../access/public.js';
import { UsageModule, UsageSink } from '../analytics/public/usage.js';
import { CirculationModule, ItemStates } from '../circulation/public.js';
import { AuthorityController } from './authority/authority.controller.js';
import { Authorities } from './authority/authority.service.js';
import { AuthorityMerges } from './authority/merge.service.js';
import { CatalogReader } from './catalog-reader.js';
import { BulkEditCatalog } from './public/bulk-edit.js';
import { CatalogMarc } from './public/marc.js';
import { CatalogingController } from './cataloging.controller.js';
import { CatalogingService } from './cataloging.service.js';
import { type CitationSource, cite } from './citation.js';
import { Collections, CollectionsController } from './collections.js';
import { Handles } from './handles.js';
import { ItemEditor } from './item-editor.js';
import { MarcImporter } from './marc-importer.js';
import { PublicRecords } from './public-records.js';
import { SheetImportController } from './sheet-import.controller.js';
import { SheetImporter } from './sheet-importer.js';
import { SruClient } from './sru-client.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { PublicApi } from '../openapi/public.js';

@Controller('v1/instances')
class InstanceController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(CatalogReader) private readonly catalog: CatalogReader,
    @Inject(OnlineAccess) private readonly online: OnlineAccess,
    @Inject(ItemStates) private readonly items: ItemStates,
    @Inject(Addresses) private readonly addresses: Addresses,
    @Inject(UsageSink) private readonly usage: UsageSink,
  ) {}

  /** APA 7, BibTeX, RIS. Chỉ tài liệu đã công bố; handle có trong detail() nên dùng được làm liên kết. */
  @Get(':id/cite')
  @Access('public')
  @PublicApi({
    summary: 'Trích dẫn APA, BibTeX, RIS', tag: 'Tài liệu',
    params: { id: { description: 'Mã tài liệu', schema: { type: 'string', format: 'uuid' } } },
    response: { description: 'Ba dạng trích dẫn', schema: { type: 'object', additionalProperties: true } },
    errors: [404],
  })
  cite(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.transaction(async (tx) => {
      const instance = (await this.catalog.detail(id)) as Omit<CitationSource, 'school' | 'pageUrl'> | null;
      if (!instance) throw new NotFoundException();
      const [brand] = await tx.query<{ school: string | null }>(sql`
        SELECT school_name ->> 'vi' AS school FROM platform.brand WHERE status = 'published'`);
      const web = await this.addresses.of('web');
      return cite({ ...instance, school: brand?.school ?? null, pageUrl: `${web ?? ''}/vi/tai-lieu/${id}` });
    });
  }

  @Get()
  @Access('public')
  @PublicApi({
    summary: 'Danh sách tài liệu công khai mới nhất', tag: 'Tài liệu',
    description: 'Hiện trả 50 bản ghi mới nhất. Phân trang bằng cursor sẽ thêm ở bản sau mà không đổi dạng mảng khi không có tham số.',
    response: { description: 'Mảng bản ghi rút gọn', schema: { type: 'array', items: { type: 'object', required: ['id', 'kind', 'title'], properties: { id: { type: 'string', format: 'uuid' }, kind: { type: 'string' }, title: {} } } } },
  })
  list() {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT id, kind, title FROM catalog.instance
         WHERE visibility = 'public' ORDER BY id DESC LIMIT 50`),
    );
  }

  @Get(':id')
  @Access('public')
  @PublicApi({
    summary: 'Chi tiết một tài liệu công khai', tag: 'Tài liệu',
    description: 'Gồm thông tin mô tả, các bản in (kèm tình trạng) và các cách đọc trực tuyến.',
    params: { id: { description: 'Mã tài liệu', schema: { type: 'string', format: 'uuid' } } },
    response: { description: 'Tài liệu', schema: { type: 'object', required: ['id', 'online', 'copies'], properties: { id: { type: 'string', format: 'uuid' }, online: { type: 'array', items: { type: 'object', additionalProperties: true } }, copies: { type: 'array', items: { type: 'object', additionalProperties: true } } }, additionalProperties: true } },
    errors: [404],
  })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.transaction(async () => {
      const instance = await this.catalog.detail(id);
      if (!instance) throw new NotFoundException();
      const copies = await this.catalog.copies([id]);
      const away = new Map((await this.items.away(copies.map((copy) => copy.id))).map((s) => [s.itemId, s]));
      const online = await this.online.now([id]);
      this.usage.record({ kind: 'investigation', instanceId: id });
      return {
        ...instance,
        online: online.map(({ label, access }) => ({ label, access })),
        copies: copies.map(({ id: itemId, instanceId: _, ...copy }) => ({
          ...copy,
          state: away.get(itemId)?.state ?? 'on_shelf',
          dueAt: away.get(itemId)?.dueAt ?? null,
        })),
      };
    });
  }
}

@Controller('v1/handles')
class HandleController {
  constructor(@Inject(PublicRecords) private readonly records: PublicRecords) {}

  /** Cổng web hỏi khi có người mở liên kết cố định. */
  @Get(':prefix/:suffix')
  @Access('public')
  async find(@Param('prefix') prefix: string, @Param('suffix') suffix: string) {
    const found = await this.records.byHandle(`${prefix}/${suffix}`);
    if (!found) throw new NotFoundException();
    return found;
  }
}

@Module({
  imports: [AccessModule, CirculationModule, UsageModule],
  controllers: [InstanceController, HandleController, CatalogingController, CollectionsController, SheetImportController, AuthorityController],
  providers: [
    BulkEditCatalog, CatalogMarc, CatalogReader, CatalogingService, Collections, ItemEditor, MarcImporter, SheetImporter, SruClient, Authorities, AuthorityMerges,
    { provide: PublicRecords, inject: [Database], useFactory: (db: Database) => new PublicRecords(db) },
    { provide: Handles, inject: [Database], useFactory: (db: Database) => new Handles(db) },
    declareWebhookEvent('vn.edu.unilib.instance.published.v1', 'Công bố biểu ghi'),
    declareWebhookEvent('vn.edu.unilib.instance.updated.v1', 'Sửa biểu ghi đang công khai'),
    declareWebhookEvent('vn.edu.unilib.instance.withdrawn.v1', 'Gỡ biểu ghi'),
  ],
  exports: [BulkEditCatalog, CatalogMarc, CatalogReader, Handles, PublicRecords],
})
export class CatalogModule {}
