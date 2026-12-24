import { Injectable, Module } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from './audit.js';

/**
 * Hai việc của quầy mượn trả chạm vào bảng của biên mục. Để ở đây cho module `circulation` gọi qua public.ts,
 * vì mỗi module chỉ ghi vào schema của mình (docs/14-muon-tra.md, mục 14.3).
 * Module riêng, không kèm CirculationModule, để hai module không phụ thuộc vòng.
 */
@Injectable()
export class DeskCatalog {
  /**
   * Biên mục khi mượn: biểu ghi chưa công bố, đánh dấu `extra.quick` để bổ sung sau, cùng một bản in.
   * Trả null nếu mã vạch vừa được người khác dùng.
   */
  async quickItem(
    tx: Tx,
    input: { title: string; author: string | null; year: number | null; barcode: string; libraryId: string },
    actorId: string,
  ): Promise<{ itemId: string; instanceId: string } | null> {
    const [taken] = await tx.query(sql`SELECT 1 FROM catalog.item WHERE barcode = ${input.barcode}`);
    if (taken) return null;
    const [instance] = await tx.query<{ id: string }>(sql`
      INSERT INTO catalog.instance (kind, title, published_year, visibility, extra)
      VALUES ('book', ${input.title}, ${input.year}, 'staff', '{"quick": true}') RETURNING id`);
    if (input.author) {
      await tx.query(sql`
        INSERT INTO catalog.contribution (instance_id, position, display_name, role)
        VALUES (${instance!.id}, 1, ${input.author}, 'author')`);
    }
    const [item] = await tx.query<{ id: string }>(sql`
      INSERT INTO catalog.item (instance_id, library_id, barcode) VALUES (${instance!.id}, ${input.libraryId}, ${input.barcode})
      ON CONFLICT (tenant_id, barcode) DO NOTHING RETURNING id`);
    if (!item) return null;
    await audit(tx, actorId, 'catalog.record.quick_create', instance!.id, { barcode: input.barcode, title: input.title });
    return { itemId: item.id, instanceId: instance!.id };
  }

  /** Bản in bị báo mất ở quầy. Tìm lại được thì biên mục viên sửa tình trạng như mọi lần. */
  async markLost(tx: Tx, itemId: string, actorId: string): Promise<void> {
    const [item] = await tx.query<{ instanceId: string; barcode: string; condition: string }>(sql`
      UPDATE catalog.item i SET condition = 'lost', version = i.version + 1
        FROM catalog.item old WHERE (old.tenant_id, old.id) = (i.tenant_id, i.id) AND i.id = ${itemId}
      RETURNING i.instance_id AS "instanceId", i.barcode, old.condition`);
    if (item && item.condition !== 'lost') {
      await audit(tx, actorId, 'catalog.item.update', item.instanceId, {
        barcode: item.barcode, changes: { condition: { from: item.condition, to: 'lost' } }, by: 'circulation',
      });
    }
  }
}

@Module({ providers: [DeskCatalog], exports: [DeskCatalog] })
export class DeskCatalogModule {}
