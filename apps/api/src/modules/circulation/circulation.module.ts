import { Inject, Injectable, Module } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';

export interface ItemState {
  readonly itemId: string;
  readonly state: 'on_loan' | 'reserved' | 'in_transit';
  readonly dueAt: string | null;
}

/** Bản in nào đang không có trên kệ. Không bao giờ trả về ai đang mượn hay đặt giữ. */
@Injectable()
export class ItemStates {
  constructor(@Inject(Database) private readonly db: Database) {}

  away(itemIds: readonly string[]): Promise<ItemState[]> {
    return this.db.transaction((tx) =>
      tx.query<ItemState>(sql`
        SELECT item_id AS "itemId", 'on_loan' AS state, due_at AS "dueAt" FROM circulation.loan
         WHERE item_id = ANY (${itemIds}::uuid[]) AND returned_at IS NULL
        UNION ALL
        SELECT item_id, 'reserved', NULL FROM circulation.hold
         WHERE item_id = ANY (${itemIds}::uuid[]) AND state = 'ready'
        UNION ALL
        SELECT item_id, 'in_transit', NULL FROM circulation.transfer
         WHERE item_id = ANY (${itemIds}::uuid[]) AND state IN ('requested','in_transit')`),
    );
  }
}

/** Module catalog dùng, nên không được phụ thuộc vào catalog. Phần quầy ở desk.module.ts. */
@Module({ providers: [ItemStates], exports: [ItemStates] })
export class CirculationModule {}
