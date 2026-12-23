import { Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { AccessModule, OnlineAccess } from '../access/public.js';
import { CirculationModule, ItemStates } from '../circulation/public.js';
import { CatalogReader } from './catalog-reader.js';
import { CatalogingController } from './cataloging.controller.js';
import { CatalogingService } from './cataloging.service.js';
import { ItemEditor } from './item-editor.js';
import { MarcImporter } from './marc-importer.js';
import { SruClient } from './sru-client.js';

@Controller('v1/instances')
class InstanceController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(CatalogReader) private readonly catalog: CatalogReader,
    @Inject(OnlineAccess) private readonly online: OnlineAccess,
    @Inject(ItemStates) private readonly items: ItemStates,
  ) {}

  @Get()
  @Access('public')
  list() {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT id, kind, title FROM catalog.instance
         WHERE visibility = 'public' ORDER BY id DESC LIMIT 50`),
    );
  }

  @Get(':id')
  @Access('public')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.transaction(async () => {
      const instance = await this.catalog.detail(id);
      if (!instance) throw new NotFoundException();
      const copies = await this.catalog.copies([id]);
      const away = new Map((await this.items.away(copies.map((copy) => copy.id))).map((s) => [s.itemId, s]));
      const online = await this.online.now([id]);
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

@Module({
  imports: [AccessModule, CirculationModule],
  controllers: [InstanceController, CatalogingController],
  providers: [CatalogReader, CatalogingService, ItemEditor, MarcImporter, SruClient],
  exports: [CatalogReader],
})
export class CatalogModule {}
