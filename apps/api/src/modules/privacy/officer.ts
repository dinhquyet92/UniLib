import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import { ACK_WORKING_DAYS, addDays, addWorkingDays, DAYS, type Kind } from './deadlines.js';
import { identityHash, markErased, unmarkErased } from './public/erased.js';
import type { EraseResult, Hold } from './public/source.js';
import { PersonalDataRegistry } from './registry.js';

/** Gia hạn tối đa theo loại (Nghị định 356/2025 Điều 5), ngày lịch, một lần. */
export const EXTEND_DAYS: Readonly<Record<Kind, number>> = { access: 10, export: 10, rectify: 10, erase: 20, restrict: 15, object: 15, withdraw: 15 };
export const ERASED_NAME = 'Người dùng đã xoá';

interface Row {
  id: string; personId: string; kind: Kind; state: string; detail: string | null; receivedAt: Date; ackDueAt: Date; dueAt: Date;
  extendedUntil: Date | null; respondedAt: Date | null; closedAt: Date | null; outcome: string | null; version: number;
  assigneeId: string | null; eraseRequestedBy: string | null; eraseApprovedBy: string | null; eraseSummary: unknown;
}
const OPEN = ['received', 'responded', 'processing'];

/** Hàng chờ và xử lý yêu cầu của người phụ trách dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.1, 3.3). */
@Injectable()
export class Officer {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PersonalDataRegistry) private readonly registry: PersonalDataRegistry,
  ) {}

  list(filter: { state?: unknown; kind?: unknown; overdue?: unknown }) {
    const state = typeof filter.state === 'string' ? filter.state : null;
    const kind = typeof filter.kind === 'string' ? filter.kind : null;
    const overdue = filter.overdue === '1' || filter.overdue === 'true';
    return this.db.transaction(async (tx) => ({
      requests: await tx.query(sql`
        SELECT r.id, r.kind, r.state, r.received_at AS "receivedAt", r.ack_due_at AS "ackDueAt", r.due_at AS "dueAt", r.extended_until AS "extendedUntil",
               r.closed_at AS "closedAt", r.assignee_id AS "assigneeId", r.version,
               p.external_id AS "personCode", p.full_name AS "personName",
               (r.closed_at IS NULL AND coalesce(r.extended_until, r.due_at) < now()) AS overdue,
               (r.closed_at IS NULL AND r.responded_at IS NULL AND r.ack_due_at < now()) AS "ackOverdue"
          FROM privacy.request r JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.person_id)
         WHERE NOT (r.kind IN ('export', 'withdraw') AND r.state = 'done')
           AND (${state}::text IS NULL OR r.state = ${state})
           AND (${kind}::text IS NULL OR r.kind = ${kind})
           AND (NOT ${overdue} OR (r.closed_at IS NULL AND coalesce(r.extended_until, r.due_at) < now()))
         ORDER BY (r.closed_at IS NULL) DESC, coalesce(r.extended_until, r.due_at) ASC LIMIT 500`),
    }));
  }

  /**
   * Thủ thư ghi giúp yêu cầu của người đã kiểm giấy tờ tại quầy (không lưu ảnh giấy tờ), nhất là người đã rời trường không còn
   * đăng nhập được. Hạn tính từ lúc ghi nhận.
   */
  createFor(code: unknown, kind: unknown, detail: unknown, officerId: string) {
    const value = clean(code, 100, 'code');
    if (typeof kind !== 'string' || !['rectify', 'erase', 'restrict', 'object'].includes(kind)) throw invalid({ kind: 'Loại yêu cầu không hợp lệ' });
    const note = typeof detail === 'string' ? detail.trim().slice(0, 2000) : '';
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const [person] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE external_id = ${value} AND status <> 'erased'`);
      if (!person) throw new NotFoundException('Không có người mang mã này');
      if (person.id === officerId) throw new ConflictException('Không tự ghi yêu cầu cho chính mình');
      const [open] = await tx.query(sql`SELECT 1 FROM privacy.request WHERE person_id = ${person.id} AND kind = ${kind} AND closed_at IS NULL`);
      if (open) throw new ConflictException('Người này đã có yêu cầu loại này đang xử lý');
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO privacy.request (person_id, kind, detail, received_at, ack_due_at, due_at, assignee_id)
        VALUES (${person.id}, ${kind}, ${note || null}, ${now}, ${addWorkingDays(now, ACK_WORKING_DAYS)}, ${addDays(now, DAYS[kind as Kind])}, ${officerId})
        RETURNING id`);
      await this.event(tx, row!.id, officerId, 'received', { channel: 'counter' });
      await audit(tx, officerId, 'privacy.request.created', row!.id, { kind, channel: 'counter' });
      return this.load(tx, row!.id);
    });
  }

  /** Chi tiết, kèm bản xem trước việc xoá: nguồn nào còn nghĩa vụ. Không có nội dung dữ liệu cá nhân. */
  detail(id: string) {
    return this.db.transaction(async (tx) => {
      const row = await this.load(tx, id);
      const events = await tx.query(sql`
        SELECT e.at, e.event, e.detail, a.full_name AS "actorName" FROM privacy.request_event e
          LEFT JOIN iam.person a ON (a.tenant_id, a.id) = (e.tenant_id, e.actor_id) WHERE e.request_id = ${id} ORDER BY e.at, e.id`);
      const [person] = await tx.query(sql`SELECT external_id AS code, full_name AS name, email, status FROM iam.person WHERE id = ${row.personId}`);
      const holds = row.kind === 'erase' && !row.closedAt ? await this.holds(tx, row.personId) : [];
      return { request: row, person, events, holds, canErase: person?.status === 'departed' && holds.length === 0 };
    });
  }

  private async load(tx: Tx, id: string, lock = false): Promise<Row> {
    const [row] = await tx.query<Row & Record<string, unknown>>(lock ? sql`
      SELECT id, person_id AS "personId", kind, state, detail, received_at AS "receivedAt", ack_due_at AS "ackDueAt", due_at AS "dueAt",
             extended_until AS "extendedUntil", responded_at AS "respondedAt", closed_at AS "closedAt", outcome, version,
             assignee_id AS "assigneeId", erase_requested_by AS "eraseRequestedBy", erase_approved_by AS "eraseApprovedBy", erase_summary AS "eraseSummary"
        FROM privacy.request WHERE id = ${id} FOR UPDATE` : sql`
      SELECT id, person_id AS "personId", kind, state, detail, received_at AS "receivedAt", ack_due_at AS "ackDueAt", due_at AS "dueAt",
             extended_until AS "extendedUntil", responded_at AS "respondedAt", closed_at AS "closedAt", outcome, version,
             assignee_id AS "assigneeId", erase_requested_by AS "eraseRequestedBy", erase_approved_by AS "eraseApprovedBy", erase_summary AS "eraseSummary"
        FROM privacy.request WHERE id = ${id}`);
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Khoá dòng, kiểm phiên bản (hai người sửa cùng lúc thì người sau nhận 409), không xử lý yêu cầu của chính mình. */
  private async open(tx: Tx, id: string, version: unknown, officerId: string): Promise<Row> {
    if (typeof version !== 'number') throw invalid({ version: 'Thiếu phiên bản của yêu cầu' });
    const row = await this.load(tx, id, true);
    if (row.personId === officerId) throw new ConflictException('Không tự xử lý yêu cầu của chính mình');
    if (row.closedAt) throw new ConflictException('Yêu cầu này đã đóng');
    if (row.version !== version) throw new ConflictException({ message: 'Yêu cầu vừa được người khác sửa', current: row });
    return row;
  }

  private async event(tx: Tx, id: string, actor: string, event: string, detail: object = {}): Promise<void> {
    await tx.query(sql`INSERT INTO privacy.request_event (request_id, actor_id, event, detail) VALUES (${id}, ${actor}, ${event}, ${JSON.stringify(detail)})`);
  }

  assign(id: string, version: unknown, officerId: string) {
    return this.db.transaction(async (tx) => {
      await this.open(tx, id, version, officerId);
      await tx.query(sql`UPDATE privacy.request SET assignee_id = ${officerId}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'assigned');
      await audit(tx, officerId, 'privacy.request.assigned', id, {});
      return this.load(tx, id);
    });
  }

  respond(id: string, version: unknown, message: unknown, officerId: string) {
    const text = clean(message, 2000, 'message');
    return this.db.transaction(async (tx) => {
      const row = await this.open(tx, id, version, officerId);
      if (row.state !== 'received') throw new ConflictException('Yêu cầu đã được phản hồi');
      await tx.query(sql`UPDATE privacy.request SET state = 'responded', responded_at = now(), outcome = ${text}, assignee_id = coalesce(assignee_id, ${officerId}), version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'responded');
      await audit(tx, officerId, 'privacy.request.responded', id, {});
      return this.load(tx, id);
    });
  }

  extend(id: string, version: unknown, reason: unknown, officerId: string) {
    const text = clean(reason, 1000, 'reason');
    return this.db.transaction(async (tx) => {
      const row = await this.open(tx, id, version, officerId);
      if (row.extendedUntil) throw new ConflictException('Chỉ được gia hạn một lần');
      await tx.query(sql`
        UPDATE privacy.request SET extended_until = due_at + ${EXTEND_DAYS[row.kind]} * interval '1 day', extension_reason = ${text}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'extended', { days: EXTEND_DAYS[row.kind] });
      await audit(tx, officerId, 'privacy.request.extended', id, { days: EXTEND_DAYS[row.kind] });
      return this.load(tx, id);
    });
  }

  /** Đóng yêu cầu sửa, hạn chế, phản đối đã xử lý tay, hoặc từ chối có lý do. */
  close(id: string, version: unknown, outcome: unknown, how: 'done' | 'refused', officerId: string) {
    const text = clean(outcome, 2000, 'outcome');
    return this.db.transaction(async (tx) => {
      const row = await this.open(tx, id, version, officerId);
      if (row.kind === 'erase' && how === 'done') throw new BadRequestException('Yêu cầu xoá hoàn tất qua bước duyệt xoá');
      await tx.query(sql`
        UPDATE privacy.request SET state = ${how}, closed_at = now(), decided_by = ${officerId}, outcome = ${text}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, how);
      await audit(tx, officerId, `privacy.request.${how}`, id, {});
      return this.load(tx, id);
    });
  }

  /** Người thứ nhất xin duyệt việc xoá. Thấy trước kết quả: có làm được hết không, hay chỉ phần tuỳ chọn. */
  proposeErase(id: string, version: unknown, officerId: string) {
    return this.db.transaction(async (tx) => {
      const row = await this.open(tx, id, version, officerId);
      if (row.kind !== 'erase') throw new BadRequestException('Chỉ yêu cầu xoá mới có bước duyệt xoá');
      if (row.eraseRequestedBy) throw new ConflictException('Đã xin duyệt xoá rồi');
      await identityHash('code', 'kiểm tra khoá'); // chưa có khoá thì dừng ngay, không để tới lúc duyệt mới biết
      await tx.query(sql`UPDATE privacy.request SET state = 'processing', erase_requested_by = ${officerId}, assignee_id = coalesce(assignee_id, ${officerId}), version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'processing', { step: 'erase_proposed' });
      await audit(tx, officerId, 'privacy.request.erase_proposed', id, {});
      return this.load(tx, id);
    });
  }

  /** Người thứ hai duyệt thì xoá thật, một giao dịch: nguồn nào lỗi là hoàn tác hết. */
  approveErase(id: string, version: unknown, officerId: string) {
    return this.db.transaction(async (tx) => {
      const row = await this.open(tx, id, version, officerId);
      if (row.kind !== 'erase' || !row.eraseRequestedBy) throw new ConflictException('Chưa có người xin duyệt xoá');
      if (row.eraseRequestedBy === officerId) throw new ConflictException('Người duyệt phải khác người xin duyệt');
      await identityHash('code', 'kiểm tra khoá');
      const [person] = await tx.query<{ status: string; code: string | null; sub: string | null }>(sql`
        SELECT status, external_id AS code, idp_subject AS sub FROM iam.person WHERE id = ${row.personId} FOR UPDATE`);
      if (!person) throw new NotFoundException();
      if (person.status === 'erased') throw new ConflictException('Hồ sơ này đã xoá rồi');
      const holds = await this.holds(tx, row.personId);
      const full = person.status === 'departed' && holds.length === 0;
      const scope = full ? 'full' : 'optional';
      const summary: Record<string, EraseResult> = {};
      for (const def of this.registry.list()) if (def.erase) summary[def.key] = await def.erase(tx, row.personId, scope);
      if (full) {
        await markErased(tx, id, [
          ...(person.code ? [{ field: 'code' as const, value: person.code }] : []),
          ...(person.sub ? [{ field: 'idp_subject' as const, value: person.sub }] : []),
        ]);
        await this.anonymise(tx, row.personId);
      }
      const outcome = full ? 'Đã xoá dữ liệu cá nhân. Những gì phải giữ theo quy định (sổ phí, chứng từ, luận văn đã nộp) vẫn còn nhưng không còn tên bạn.'
        : `Đã xoá phần bạn tự chọn dùng. Chưa xoá hết vì: ${person.status === 'departed' ? '' : 'bạn còn đang học hoặc làm việc ở trường; '}${holds.map((h) => h.message.vi).join('; ')}.`;
      const state = full ? 'done' : 'partial';
      await tx.query(sql`
        UPDATE privacy.request SET state = ${state}, closed_at = now(), decided_by = ${officerId}, erase_approved_by = ${officerId},
               erase_summary = ${JSON.stringify(summary)}, outcome = ${outcome}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, state, { scope, summary });
      await audit(tx, officerId, 'privacy.request.erased', id, { scope, summary });
      return this.load(tx, id);
    });
  }

  /** Giữ dòng và `id` (nhiều khoá ngoại trỏ tới, sổ phí không xoá được); chỉ bỏ những gì nhận ra người. Không dùng DELETE. */
  private async anonymise(tx: Tx, personId: string): Promise<void> {
    await tx.query(sql`DELETE FROM iam.affiliation WHERE person_id = ${personId}`);
    await tx.query(sql`DELETE FROM iam.role_grant WHERE person_id = ${personId}`);
    await tx.query(sql`DELETE FROM iam.account_mismatch WHERE person_id = ${personId}`);
    await tx.query(sql`
      UPDATE iam.person SET full_name = ${ERASED_NAME}, email = NULL, external_id = NULL, idp_subject = NULL,
             status = 'erased', keep_history = false, synced_at = NULL WHERE id = ${personId}`);
  }

  private async holds(tx: Tx, personId: string): Promise<(Hold & { source: string })[]> {
    const out: (Hold & { source: string })[] = [];
    for (const def of this.registry.list()) for (const hold of (await def.holds?.(tx, personId)) ?? []) out.push({ source: def.key, ...hold });
    return out;
  }

  /** Người quay lại học: gỡ dấu để đồng bộ nhập được lại. Có nhật ký. */
  unmark(code: unknown, officerId: string) {
    const value = clean(code, 100, 'code');
    return this.db.transaction(async (tx) => {
      const removed = await unmarkErased(tx, 'code', value);
      if (!removed) throw new NotFoundException('Mã này không có dấu đã xoá');
      await audit(tx, officerId, 'privacy.identity.unmarked', 'code', {});
      return { removed: true };
    });
  }
}

function clean(value: unknown, max: number, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid({ [field]: 'Hãy nhập nội dung' });
  if (text.length > max) throw invalid({ [field]: `Tối đa ${max} ký tự` });
  return text;
}

