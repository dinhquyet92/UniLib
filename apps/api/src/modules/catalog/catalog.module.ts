import { Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';

@Controller('v1/instances')
class InstanceController {
  constructor(@Inject(Database) private readonly db: Database) {}

  // Không câu nào nhắc tới tenant_id: RLS lọc theo trường của giao dịch.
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
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const [instance] = await this.db.transaction((tx) =>
      tx.query(sql`
        SELECT id, kind, title, language, published_year AS "publishedYear"
          FROM catalog.instance WHERE id = ${id} AND visibility = 'public'`),
    );
    if (!instance) throw new NotFoundException();
    return instance;
  }
}

@Module({ controllers: [InstanceController] })
export class CatalogModule {}
