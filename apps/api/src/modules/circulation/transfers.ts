/** Điều chuyển sách giữa các cơ sở (docs/dac-ta/circulation-nang-cao.md, mục 8): quầy xem, ghi đã gửi, đã nhận, không tìm thấy. */
import { Controller, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit } from '../catalog/public.js';
import { Desk, deskAt, isManager, refuse, uuid } from './desk.js';

interface Transfer {
  id: string; itemId: string; instanceId: string; fromLibrary: string; toLibrary: string; holdId: string | null;
  state: 'requested' | 'in_transit' | 'received' | 'cancelled';
}

@Injectable()
export class Transfers {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Desk) private readonly desk: Desk,
  ) {}

  /** Mọi cuốn đang đi hoặc chờ đi, từ hoặc tới một cơ sở. Không có tên bạn đọc. */
  list(libraryId: string) {
    return this.db.transaction((tx) => tx.query(sql`
      SELECT t.id, t.state, t.from_library AS "fromId", f.name AS "from", t.to_library AS "toId", g.name AS "to",
             i.barcode, repository.shown_title(c.tenant_id, c.id, c.title) AS title, h.id IS NOT NULL AS "forHold", t.requested_at AS "requestedAt", t.shipped_at AS "shippedAt"
        FROM circulation.transfer t
        JOIN iam.library f ON (f.tenant_id, f.id) = (t.tenant_id, t.from_library)
        JOIN iam.library g ON (g.tenant_id, g.id) = (t.tenant_id, t.to_library)
        JOIN catalog.item i ON (i.tenant_id, i.id) = (t.tenant_id, t.item_id)
        JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
        LEFT JOIN circulation.hold h ON (h.tenant_id, h.id) = (t.tenant_id, t.hold_id) AND h.state = 'waiting'
       WHERE t.state IN ('requested','in_transit') AND (t.from_library = ${libraryId} OR t.to_library = ${libraryId})
       ORDER BY t.requested_at, t.id LIMIT 500`));
  }

  ship(id: string, user: Principal) {
    return this.act(id, user, 'ship', async (tx, transfer) => {
      if (!deskAt(user, transfer.fromLibrary)) throw refuse('wrong_library', 403);
      if (transfer.state !== 'requested') throw refuse('not_open');
      await tx.query(sql`UPDATE circulation.transfer SET state = 'in_transit', shipped_at = now() WHERE id = ${id}`);
      return { state: 'in_transit' as const };
    });
  }

  receive(id: string, user: Principal) {
    return this.act(id, user, 'receive', async (tx, transfer) => {
      if (!deskAt(user, transfer.toLibrary)) throw refuse('wrong_library', 403);
      if (transfer.state !== 'in_transit') throw refuse('not_open');
      await tx.query(sql`UPDATE circulation.transfer SET state = 'received', received_at = now() WHERE id = ${id}`);
      return { state: 'received' as const, ...(await this.desk.arrived(tx, transfer.itemId, transfer.toLibrary, transfer.holdId)) };
    });
  }

  /** Không tìm thấy cuốn sách: chưa gửi thì quầy gửi ghi được, đã gửi mà thất lạc thì chỉ quản lý. Tìm cuốn khác cho người đặt. */
  cancel(id: string, user: Principal) {
    return this.act(id, user, 'cancel', async (tx, transfer) => {
      if (transfer.state !== 'requested' && transfer.state !== 'in_transit') throw refuse('not_open');
      if (transfer.state === 'requested' ? !deskAt(user, transfer.fromLibrary) : !isManager(user)) throw refuse('wrong_library', 403);
      await tx.query(sql`UPDATE circulation.transfer SET state = 'cancelled' WHERE id = ${id}`);
      const [waiting] = await tx.query(sql`
        UPDATE circulation.hold SET item_id = NULL WHERE id = ${transfer.holdId} AND state = 'waiting' RETURNING 1 AS found`);
      if (waiting) await this.desk.summon(tx, transfer.holdId!, transfer.instanceId, transfer.toLibrary, transfer.itemId);
      return { state: 'cancelled' as const };
    });
  }

  private act<T>(id: string, user: Principal, action: string, job: (tx: Tx, transfer: Transfer) => Promise<T>) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [transfer] = await tx.query<Transfer>(sql`
        SELECT t.id, t.item_id AS "itemId", i.instance_id AS "instanceId", t.from_library AS "fromLibrary",
               t.to_library AS "toLibrary", t.hold_id AS "holdId", t.state
          FROM circulation.transfer t JOIN catalog.item i ON (i.tenant_id, i.id) = (t.tenant_id, t.item_id)
         WHERE t.id = ${id} FOR UPDATE OF t`);
      if (!transfer) throw new NotFoundException();
      const result = await job(tx, transfer);
      await audit(tx, actor, `circulation.transfer.${action}`, `transfer:${id}`, {});
      return result;
    });
  }
}

@Controller('v1/circulation/transfers')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class TransferController {
  constructor(@Inject(Transfers) private readonly transfers: Transfers) {}

  @Get()
  list(@Query('libraryId') libraryId: unknown, @CurrentUser() user: Principal) {
    const id = uuid(libraryId, 'libraryId');
    if (!deskAt(user, id)) throw refuse('wrong_library', 403);
    return this.transfers.list(id);
  }

  @Post(':id/ship')
  @HttpCode(200)
  ship(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.transfers.ship(id, user);
  }

  @Post(':id/receive')
  @HttpCode(200)
  receive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.transfers.receive(id, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.transfers.cancel(id, user);
  }
}
