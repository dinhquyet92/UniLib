/** Ghi đè chặn tại quầy, có người khác duyệt (docs/dac-ta/circulation-nang-cao.md). */
import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { Desk, isManager, MESSAGES, refuse, staff, uuid } from './desk.js';
import { emit } from './emit.js';
import { APPROVAL_HOURS } from './permits.js';
import type { Refusal } from './public/loans.js';

/** Yêu cầu hiện trên màn hình trong chừng này giờ. */
const SHOWN_HOURS = 24;

interface Row extends Record<string, unknown> {
  id: string; state: 'pending' | 'approved' | 'rejected' | 'used'; blocks: Refusal[]; reason: string; barcode: string; title: string;
  personName: string; personCode: string | null; requestedById: string; requestedBy: string; requestedAt: string;
  decidedBy: string | null; expired: boolean;
}

@Injectable()
export class Overrides {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Desk) private readonly desk: Desk,
  ) {}

  /** Quản lý thấy mọi yêu cầu; thủ thư chỉ thấy yêu cầu của mình. */
  list(user: Principal) {
    const me = actorOf(user);
    const all = isManager(user);
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Row>(sql`
        SELECT o.id, o.state, o.blocks, o.reason, i.barcode, repository.shown_title(c.tenant_id, c.id, c.title) AS title, p.full_name AS "personName", p.external_id AS "personCode",
               o.requested_by AS "requestedById", r.full_name AS "requestedBy", o.requested_at AS "requestedAt", d.full_name AS "decidedBy",
               o.state = 'approved' AND o.decided_at <= now() - make_interval(hours => ${APPROVAL_HOURS}::int) AS expired
          FROM circulation.override o
          JOIN iam.person p ON (p.tenant_id, p.id) = (o.tenant_id, o.person_id)
          JOIN iam.person r ON (r.tenant_id, r.id) = (o.tenant_id, o.requested_by)
          LEFT JOIN iam.person d ON (d.tenant_id, d.id) = (o.tenant_id, o.decided_by)
          JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id)
          JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
         WHERE o.requested_at > now() - make_interval(hours => ${SHOWN_HOURS}::int) AND (${all}::boolean OR o.requested_by = ${me})
         ORDER BY o.state = 'pending' DESC, o.requested_at DESC, o.id LIMIT 100`);
      return rows.map(({ blocks, requestedById, ...row }) => ({
        ...row, blocks: blocks.map((code) => MESSAGES[code]), mine: requestedById === me,
      }));
    });
  }

  request(body: Record<string, unknown>, user: Principal) {
    const me = actorOf(user);
    const personId = uuid(body.personId, 'personId');
    const barcode = typeof body.barcode === 'string' ? body.barcode.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.normalize('NFC').trim() : '';
    if (!reason || reason.length > 500) throw invalid({ reason: 'Hãy ghi lý do, tối đa 500 ký tự' });
    return this.db.transaction(async (tx) => {
      const { itemId, blocks } = await this.desk.blocksOf(tx, personId, barcode, staff(user));
      // Yêu cầu cũ cho đúng bạn đọc và cuốn này nhường chỗ: chặn hay lý do có thể đã khác.
      await tx.query(sql`
        UPDATE circulation.override SET state = 'rejected', decided_by = ${me}, decided_at = now()
         WHERE person_id = ${personId} AND item_id = ${itemId} AND state IN ('pending','approved')`);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO circulation.override (person_id, item_id, blocks, reason, requested_by)
        VALUES (${personId}, ${itemId}, ${blocks}, ${reason}, ${me}) RETURNING id`);
      await audit(tx, me, 'circulation.override.request', `override:${row!.id}`, { blocks, reason });
      return { id: row!.id, blocks: blocks.map((code) => MESSAGES[code]) };
    });
  }

  decide(id: string, approve: boolean, user: Principal) {
    if (!isManager(user)) throw new ForbiddenException('Chỉ quản lý mượn trả được duyệt ghi đè');
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ state: string; requestedBy: string; personId: string; personCode: string | null; stale: boolean }>(sql`
        SELECT o.state, o.requested_by AS "requestedBy", o.person_id AS "personId", p.external_id AS "personCode",
               o.requested_at <= now() - make_interval(hours => ${SHOWN_HOURS}::int) AS stale
          FROM circulation.override o JOIN iam.person p ON (p.tenant_id, p.id) = (o.tenant_id, o.person_id)
         WHERE o.id = ${id} FOR UPDATE OF o`);
      if (!row) throw new NotFoundException();
      if (row.state !== 'pending' || row.stale) throw refuse('not_open');
      if (approve && row.requestedBy === me) throw refuse('self_approval', 403);
      const state = approve ? 'approved' : 'rejected';
      await tx.query(sql`UPDATE circulation.override SET state = ${state}, decided_by = ${me}, decided_at = now() WHERE id = ${id}`);
      if (approve) await emit(tx, 'vn.edu.unilib.override.approved.v1', `overrides/${id}`, { personId: row.personId, personCode: row.personCode, overrideId: id });
      await audit(tx, me, `circulation.override.${approve ? 'approve' : 'reject'}`, `override:${id}`, {});
      return { state };
    });
  }
}

@Controller('v1/circulation/overrides')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class OverrideController {
  constructor(@Inject(Overrides) private readonly overrides: Overrides) {}

  @Get()
  list(@CurrentUser() user: Principal) {
    return this.overrides.list(user);
  }

  @Post()
  request(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.overrides.request(body ?? {}, user);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.overrides.decide(id, true, user);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.overrides.decide(id, false, user);
  }
}
