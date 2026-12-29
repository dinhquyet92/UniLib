import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { today } from '../access/public.js';
import { closeReading } from '../access/public/restriction.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { withdrawRestricted } from '../catalog/public/restriction.js';
import type { Features } from '../events/public/features.js';
import type { Notifier } from '../notification/public/notify.js';
import { PENDING, REVIEW_DUE, STOPPED } from './templates.js';

/** Cờ theo trường, mặc định tắt: đề nghị hạn chế, câu hỏi bí mật nhà nước bắt buộc và bộ đếm. Phần chặn trong CSDL và decide.ts luôn chạy. */
export const FEATURE = 'thesis_compliance';
/** Vai trò xem, đặt và gỡ hạn chế. */
export const RESTRICTED = 'repository_restricted';
/** Thay nhan đề cho người không có vai trò trên. */
export const MASK = 'Đề tài hạn chế';

export type Kind = 'fulltext' | 'hidden';
export type State = 'proposed' | 'confirmed' | 'active' | 'declined' | 'cancelled' | 'lifted';
export const TABS = ['pending', 'active', 'closed'] as const;
export type Tab = (typeof TABS)[number];
const IN_TAB: Record<Tab, readonly State[]> = { pending: ['proposed', 'confirmed'], active: ['active'], closed: ['declined', 'cancelled', 'lifted'] };

/** Ngừng phát khẩn cấp chưa có văn bản: hẹn xét lại sớm. */
const STOP_REVIEW_DAYS = 7;
const REMIND_EVERY_DAYS = 7;
const LIMIT = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface RestrictionView {
  readonly id: string;
  readonly instanceId: string;
  readonly submissionId: string | null;
  readonly title: string;
  readonly kind: Kind;
  readonly state: State;
  readonly basis: string;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  /** Đến hoặc quá ngày xét lại mà vẫn còn hiệu lực. */
  readonly overdue: boolean;
  /** Đặt bằng nút "Ngừng phát và báo người phụ trách". */
  readonly stopped: boolean;
  readonly requestedBy: string;
  readonly requestedAt: string;
  readonly confirmedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly liftRequestedBy: string | null;
  readonly liftRequestedAt: string | null;
  readonly liftReason: string | null;
  readonly liftedBy: string | null;
  readonly liftedAt: string | null;
  readonly version: number;
  readonly can: { readonly decide: boolean; readonly change: boolean; readonly requestLift: boolean; readonly lift: boolean };
}
export interface RestrictionList {
  readonly today: string;
  readonly counts: Readonly<Record<Tab, number>> & { readonly overdue: number };
  readonly restrictions: RestrictionView[];
}
/** Phần hiện trong màn hình một bản nộp. basis, documentRef, note: null với thủ thư không có vai trò repository_restricted. */
export interface SubmissionRestriction {
  readonly id: string;
  readonly kind: Kind;
  readonly state: State;
  readonly basis: string | null;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  readonly note: string | null;
}

interface Row {
  readonly id: string;
  readonly instanceId: string;
  readonly kind: Kind;
  readonly state: State;
  readonly documentRef: string | null;
  readonly reviewOn: string | null;
  readonly requestedBy: string;
  readonly liftRequestedBy: string | null;
  readonly stopped: boolean;
  readonly version: number;
}
type Body = Record<string, unknown>;

export const holds = (user: Principal, role: string) => user.roles.some((grant) => grant.role === role);

/**
 * Hạn chế công bố (docs/dac-ta/phap-ly-vn.md, mục 3.6): người nộp đề nghị, GVHD xác nhận, người có vai trò
 * repository_restricted quyết. Đặt hạn chế thì đóng quyền đọc và rút biểu ghi trong cùng giao dịch; CSDL tự giữ từ đó.
 * Gỡ hạn chế không mở lại gì. Nhật ký chỉ ghi mã và số lượng.
 * Thứ tự khoá: bản nộp, tài liệu số, biểu ghi, như lúc công bố.
 */
export class Restrictions {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly notifier: Notifier,
  ) {}

  list(tab: Tab, user: Principal): Promise<RestrictionList> {
    return this.db.transaction((tx) => this.read(tx, tab, actorOf(user)));
  }

  /** Đặt thẳng, không qua đề nghị: dùng được cho mọi biểu ghi. Đề nghị đang chờ của biểu ghi đó coi như đã giải quyết. */
  create(body: Body, user: Principal): Promise<RestrictionList> {
    const me = actorOf(user);
    if (typeof body.instanceId !== 'string' || !UUID.test(body.instanceId)) throw invalid({ instanceId: 'Hãy nhập đúng mã biểu ghi' });
    const instanceId = body.instanceId;
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      await this.lockTarget(tx, instanceId);
      const [active] = await tx.query(sql`SELECT 1 FROM repository.restriction WHERE instance_id = ${instanceId} AND state = 'active'`);
      if (active) throw refuse('Biểu ghi này đang có hạn chế. Hãy sửa hoặc gỡ hạn chế đó trước.');
      await tx.query(sql`
        UPDATE repository.restriction SET state = 'cancelled', version = version + 1
         WHERE instance_id = ${instanceId} AND state IN ('proposed','confirmed')`);
      const done = await this.enforce(tx, instanceId, fields.kind, me);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.restriction (instance_id, kind, state, basis, document_ref, review_on, requested_by, decided_by, decided_at)
        VALUES (${instanceId}, ${fields.kind}, 'active', ${fields.basis}, ${fields.documentRef}, ${fields.reviewOn}, ${me}, ${me}, now()) RETURNING id`);
      await audit(tx, me, 'repository.restriction.create', instanceId, { restrictionId: row!.id, kind: fields.kind, ...done });
      return this.read(tx, 'active', me);
    });
  }

  /** Quyết một đề nghị GVHD đã xác nhận. */
  decide(id: string, body: Body, user: Principal): Promise<RestrictionList> {
    const me = actorOf(user);
    const { decision } = body;
    if (decision !== 'approve' && decision !== 'decline') throw invalid({ decision: 'Hãy chọn đặt hạn chế hoặc từ chối' });
    const note = textOf(body.note, 'note', { required: decision === 'decline' });
    const fields = decision === 'approve' ? parse(body) : null;
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state === 'proposed') throw refuse('Đề nghị này còn chờ giảng viên hướng dẫn xác nhận');
      if (row.state !== 'confirmed') throw refuse('Đề nghị này không còn chờ quyết định');
      if (!fields) {
        await tx.query(sql`
          UPDATE repository.restriction SET state = 'declined', decided_by = ${me}, decided_at = now(), decision_note = ${note}, version = version + 1
           WHERE id = ${id}`);
        await audit(tx, me, 'repository.restriction.decline', row.instanceId, { restrictionId: id });
        return this.read(tx, 'pending', me);
      }
      const [active] = await tx.query(sql`SELECT 1 FROM repository.restriction WHERE instance_id = ${row.instanceId} AND state = 'active'`);
      if (active) throw refuse('Biểu ghi này đang có hạn chế. Hãy sửa hoặc gỡ hạn chế đó trước.');
      const done = await this.enforce(tx, row.instanceId, fields.kind, me);
      await tx.query(sql`
        UPDATE repository.restriction
           SET state = 'active', kind = ${fields.kind}, basis = ${fields.basis}, document_ref = ${fields.documentRef}, review_on = ${fields.reviewOn},
               decided_by = ${me}, decided_at = now(), decision_note = ${note}, version = version + 1
         WHERE id = ${id}`);
      await audit(tx, me, 'repository.restriction.approve', row.instanceId, { restrictionId: id, kind: fields.kind, ...done });
      return this.read(tx, 'pending', me);
    });
  }

  /** Sửa hạn chế đang có hiệu lực: bổ sung số văn bản sau khi ngừng phát, gia hạn, đổi loại. */
  change(id: string, body: Body, user: Principal): Promise<RestrictionList> {
    const me = actorOf(user);
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state !== 'active') throw refuse('Hạn chế này không còn hiệu lực');
      // Từ ẩn xuống chỉ hạn chế toàn văn là nới ra: phải gỡ bằng hai người rồi đặt lại.
      if (row.kind === 'hidden' && fields.kind === 'fulltext') throw invalid({ kind: 'Không giảm mức hạn chế tại đây. Hãy gỡ (cần hai người) rồi đặt lại.' });
      const done = row.kind === fields.kind ? {} : await this.enforce(tx, row.instanceId, fields.kind, me);
      await tx.query(sql`
        UPDATE repository.restriction
           SET kind = ${fields.kind}, basis = ${fields.basis}, document_ref = ${fields.documentRef}, review_on = ${fields.reviewOn},
               reminded_at = CASE WHEN review_on = ${fields.reviewOn}::date THEN reminded_at END, version = version + 1
         WHERE id = ${id}`);
      await audit(tx, me, 'repository.restriction.update', row.instanceId, { restrictionId: id, kind: fields.kind, ...done });
      return this.read(tx, 'active', me);
    });
  }

  requestLift(id: string, body: Body, user: Principal): Promise<RestrictionList> {
    const me = actorOf(user);
    const reason = textOf(body.reason, 'reason', { required: true });
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state !== 'active') throw refuse('Hạn chế này không còn hiệu lực');
      if (row.liftRequestedBy) throw refuse('Đã có người đề nghị gỡ hạn chế này');
      await tx.query(sql`
        UPDATE repository.restriction SET lift_requested_by = ${me}, lift_requested_at = now(), lift_reason = ${reason}, version = version + 1
         WHERE id = ${id}`);
      await audit(tx, me, 'repository.restriction.lift_request', row.instanceId, { restrictionId: id });
      return this.read(tx, 'active', me);
    });
  }

  /**
   * Người thứ hai duyệt việc gỡ, hoặc bỏ đề nghị gỡ. Gỡ xong tài liệu vẫn đóng và biểu ghi vẫn rút: ai mở thì mở bằng tay
   * ở biên mục. Chỉ trả lại các khoá nội dung do nút ngừng phát thu hồi, để mở lại được mà không phải dựng lại trang.
   */
  lift(id: string, body: Body, user: Principal): Promise<RestrictionList> {
    const me = actorOf(user);
    const { decision } = body;
    if (decision !== 'approve' && decision !== 'decline') throw invalid({ decision: 'Hãy chọn gỡ hoặc giữ hạn chế' });
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state !== 'active' || !row.liftRequestedBy) throw refuse('Hạn chế này không có đề nghị gỡ đang chờ');
      if (decision === 'decline') {
        await tx.query(sql`
          UPDATE repository.restriction SET lift_requested_by = NULL, lift_requested_at = NULL, lift_reason = NULL, version = version + 1 WHERE id = ${id}`);
        await audit(tx, me, 'repository.restriction.lift_decline', row.instanceId, { restrictionId: id });
        return this.read(tx, 'active', me);
      }
      if (row.liftRequestedBy === me) throw new ForbiddenException({ code: 'two_people', message: 'Người đề nghị gỡ không tự duyệt được. Hãy nhờ người khác có cùng vai trò.' });
      const keys = await tx.query(sql`
        UPDATE repository.file_key k SET revoked_at = NULL
          FROM repository.file f JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
          JOIN repository.restriction r ON (r.tenant_id, r.instance_id) = (o.tenant_id, o.instance_id)
         WHERE (k.tenant_id, k.file_id) = (f.tenant_id, f.id) AND r.id = ${id} AND k.revoked_at = r.stopped_at RETURNING k.file_id`);
      await tx.query(sql`
        UPDATE repository.restriction SET state = 'lifted', lifted_by = ${me}, lifted_at = now(), version = version + 1 WHERE id = ${id}`);
      await audit(tx, me, 'repository.restriction.lift', row.instanceId, { restrictionId: id, keys: keys.length });
      return this.read(tx, 'active', me);
    });
  }

  /**
   * "Ngừng phát và báo người phụ trách": ẩn biểu ghi, đóng quyền đọc, thu hồi khoá trang, báo mọi người có vai trò. Không xoá
   * gì. Bấm lại không sao. Không đòi phiên bản hay văn bản: đây là nút khẩn cấp.
   */
  stop(body: Body, user: Principal): Promise<{ stopped: true; notified: number }> {
    const me = actorOf(user);
    if (typeof body.instanceId !== 'string' || !UUID.test(body.instanceId)) throw invalid({ instanceId: 'Hãy nhập đúng mã biểu ghi' });
    const instanceId = body.instanceId;
    const reason = textOf(body.reason, 'reason', { required: true }) as string;
    return this.db.transaction(async (tx) => {
      await this.lockTarget(tx, instanceId);
      const [active] = await tx.query<{ id: string; kind: Kind; stopped: boolean }>(sql`
        SELECT id, kind, stopped_at IS NOT NULL AS stopped FROM repository.restriction WHERE instance_id = ${instanceId} AND state = 'active' FOR UPDATE`);
      if (active?.kind === 'hidden' && active.stopped) return { stopped: true, notified: 0 };
      const done = await this.enforce(tx, instanceId, 'hidden', me);
      const [row] = active
        ? await tx.query<{ id: string }>(sql`
            UPDATE repository.restriction
               SET kind = 'hidden', stopped_at = now(), reminded_at = NULL,
                   lift_requested_by = NULL, lift_requested_at = NULL, lift_reason = NULL, version = version + 1
             WHERE id = ${active.id} RETURNING id`)
        : await tx.query<{ id: string }>(sql`
            INSERT INTO repository.restriction (instance_id, kind, state, basis, review_on, stopped_at, requested_by, decided_by, decided_at)
            VALUES (${instanceId}, 'hidden', 'active', ${reason}, ${today()}::date + ${STOP_REVIEW_DAYS}::int, now(), ${me}, ${me}, now()) RETURNING id`);
      const keys = await tx.query(sql`
        UPDATE repository.file_key SET revoked_at = now()
         WHERE revoked_at IS NULL AND file_id IN (
               SELECT f.id FROM repository.file f JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
                WHERE o.instance_id = ${instanceId}) RETURNING file_id`);
      const notified = await this.tell(tx, STOPPED, row!.id);
      await audit(tx, me, 'repository.restriction.stop', instanceId, { restrictionId: row!.id, ...done, keys: keys.length, notified });
      return { stopped: true, notified };
    });
  }

  /** Quá ngày xét lại thì chỉ nhắc, không bao giờ tự gỡ. */
  @BackgroundJob({ name: 'Nhắc xét lại hạn chế công bố', everyMs: 3_600_000, scope: 'tenant' })
  async remind(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = await tx.query<{ id: string }>(sql`
        UPDATE repository.restriction SET reminded_at = now()
         WHERE id IN (SELECT id FROM repository.restriction
                       WHERE state = 'active' AND review_on <= ${today()}::date
                         AND (reminded_at IS NULL OR reminded_at <= now() - make_interval(days => ${REMIND_EVERY_DAYS}))
                       ORDER BY review_on LIMIT ${LIMIT} FOR UPDATE SKIP LOCKED)
        RETURNING id`);
      for (const { id } of due) await this.tell(tx, REVIEW_DUE, id);
      return due.length;
    });
  }

  // ---------------------------------------------------------------- phần của một bản nộp, gọi từ Submissions trong giao dịch của nó

  enabled(): Promise<boolean> {
    return this.features.isOn(FEATURE);
  }

  async assertEnabled(): Promise<void> {
    if (!(await this.enabled())) throw new NotFoundException();
  }

  /** Hạn chế mới nhất của biểu ghi, bản còn hiệu lực trước. */
  async latest(tx: Tx, instanceId: string, full: boolean): Promise<SubmissionRestriction | null> {
    const [row] = await tx.query<SubmissionRestriction & Record<string, unknown>>(sql`
      SELECT id, kind, state, CASE WHEN ${full}::boolean THEN basis END AS basis, CASE WHEN ${full}::boolean THEN document_ref END AS "documentRef",
             review_on::text AS "reviewOn", CASE WHEN ${full}::boolean THEN decision_note END AS note
        FROM repository.restriction WHERE instance_id = ${instanceId}
       ORDER BY state = 'active' DESC, state IN ('proposed','confirmed') DESC, requested_at DESC, id DESC LIMIT 1`);
    return row ?? null;
  }

  active(tx: Tx, instanceId: string): Promise<Kind | null> {
    return tx.query<{ kind: Kind }>(sql`SELECT kind FROM repository.restriction WHERE instance_id = ${instanceId} AND state = 'active'`)
      .then(([row]) => row?.kind ?? null);
  }

  /** Nhan đề của bản nộp này phải che với người không có vai trò repository_restricted. Khớp với cột "masked" ở summaries(). */
  async masked(tx: Tx, instanceId: string): Promise<boolean> {
    const [row] = await tx.query<{ masked: boolean }>(sql`SELECT repository.is_masked(tenant_id, id) AS masked FROM catalog.instance WHERE id = ${instanceId}`);
    return row?.masked ?? false;
  }

  async assertVisible(tx: Tx, instanceId: string, user: Principal): Promise<void> {
    if (!holds(user, RESTRICTED) && (await this.masked(tx, instanceId))) throw forbidden();
  }

  async propose(tx: Tx, instanceId: string, me: string, body: Body): Promise<void> {
    const errors: Record<string, string> = {};
    if (body.kind !== 'fulltext' && body.kind !== 'hidden') errors.kind = 'Hãy chọn mức hạn chế';
    if (Object.keys(errors).length) throw invalid(errors);
    const basis = textOf(body.basis, 'basis', { required: true });
    const documentRef = textOf(body.documentRef, 'documentRef', { max: 200 });
    const [open] = await tx.query(sql`
      SELECT 1 FROM repository.restriction WHERE instance_id = ${instanceId} AND state IN ('proposed','confirmed','active')`);
    if (open) throw refuse('Bản nộp này đã có đề nghị hoặc hạn chế rồi');
    const [row] = await tx.query<{ id: string }>(sql`
      INSERT INTO repository.restriction (instance_id, kind, basis, document_ref, requested_by)
      VALUES (${instanceId}, ${body.kind as string}, ${basis}, ${documentRef}, ${me}) RETURNING id`);
    await audit(tx, me, 'repository.restriction.propose', instanceId, { restrictionId: row!.id, kind: body.kind });
  }

  async cancel(tx: Tx, instanceId: string, me: string): Promise<void> {
    const [row] = await tx.query<{ id: string }>(sql`
      UPDATE repository.restriction SET state = 'cancelled', version = version + 1
       WHERE instance_id = ${instanceId} AND state IN ('proposed','confirmed') AND requested_by = ${me} RETURNING id`);
    if (!row) throw refuse('Không có đề nghị nào của bạn đang chờ');
    await audit(tx, me, 'repository.restriction.cancel', instanceId, { restrictionId: row.id });
  }

  /** GVHD xác nhận hoặc không đồng ý. */
  async confirm(tx: Tx, instanceId: string, me: string, body: Body): Promise<void> {
    const { decision } = body;
    if (decision !== 'confirm' && decision !== 'decline') throw invalid({ decision: 'Hãy chọn xác nhận hoặc không đồng ý' });
    const note = textOf(body.note, 'note', { required: decision === 'decline' });
    const [row] = await tx.query<{ id: string }>(sql`
      SELECT id FROM repository.restriction WHERE instance_id = ${instanceId} AND state = 'proposed' FOR UPDATE`);
    if (!row) throw refuse('Không có đề nghị nào đang chờ bạn xác nhận');
    if (decision === 'confirm') {
      await tx.query(sql`
        UPDATE repository.restriction SET state = 'confirmed', confirmed_by = ${me}, confirmed_at = now(), version = version + 1 WHERE id = ${row.id}`);
      await this.tell(tx, PENDING, row.id);
    } else {
      await tx.query(sql`
        UPDATE repository.restriction SET state = 'declined', decided_by = ${me}, decided_at = now(), decision_note = ${note}, version = version + 1
         WHERE id = ${row.id}`);
    }
    await audit(tx, me, `repository.restriction.${decision === 'confirm' ? 'confirm' : 'advisor_decline'}`, instanceId, { restrictionId: row.id });
  }

  // ---------------------------------------------------------------- phần trong

  /** Đóng mọi thứ trước, rồi bên gọi mới ghi hạn chế: CSDL từ chối hạn chế khi còn gì đang mở. */
  private async enforce(tx: Tx, instanceId: string, kind: Kind, me: string): Promise<{ closed: number; withdrawn: boolean }> {
    const closed = await closeReading(tx, instanceId);
    const withdrawn = kind === 'hidden' && (await withdrawRestricted(tx, instanceId, me));
    await tx.query(sql`
      UPDATE repository.open_period SET closed_at = greatest(now(), opened_at), close_reason = 'restricted'
       WHERE closed_at IS NULL AND submission_id IN (SELECT id FROM repository.submission WHERE instance_id = ${instanceId})`);
    return { closed, withdrawn };
  }

  private async lockTarget(tx: Tx, instanceId: string): Promise<void> {
    await tx.query(sql`SELECT 1 FROM repository.submission WHERE instance_id = ${instanceId} FOR UPDATE`);
    const [found] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId}`);
    if (!found) throw new NotFoundException();
  }

  private async locked(tx: Tx, id: string, version: unknown): Promise<Row> {
    const [target] = await tx.query<{ instanceId: string }>(sql`SELECT instance_id AS "instanceId" FROM repository.restriction WHERE id = ${id}`);
    if (!target) throw new NotFoundException();
    await this.lockTarget(tx, target.instanceId);
    await tx.query(sql`SELECT 1 FROM repository.restriction WHERE id = ${id} FOR UPDATE`);
    const [row] = await tx.query<Row & Record<string, unknown>>(sql`
      SELECT id, instance_id AS "instanceId", kind, state, document_ref AS "documentRef", review_on::text AS "reviewOn",
             requested_by AS "requestedBy", lift_requested_by AS "liftRequestedBy", stopped_at IS NOT NULL AS stopped, version
        FROM repository.restriction WHERE id = ${id}`);
    if (!Number.isInteger(version)) throw invalid({ version: 'Thiếu số phiên bản' });
    if (row!.version !== version) throw new ConflictException({ code: 'conflict', message: 'Người khác vừa thay đổi hạn chế này. Chưa lưu gì của bạn.' });
    return row!;
  }

  /** Mọi người đang giữ vai trò. Thư chỉ gửi khi trường bật thông báo; trả về số người được xếp thư. */
  private async tell(tx: Tx, template: string, id: string): Promise<number> {
    const people = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT p.id FROM iam.role_grant g JOIN iam.person p ON (p.tenant_id, p.id) = (g.tenant_id, g.person_id)
       WHERE g.role = ${RESTRICTED} AND (g.expires_at IS NULL OR g.expires_at > now()) AND p.status = 'active'`);
    for (const { id: personId } of people) await this.notifier.send({ personId, template, data: {}, ref: `restrictions/${id}` });
    return people.length;
  }

  private async read(tx: Tx, tab: Tab, me: string): Promise<RestrictionList> {
    const rows = await tx.query<Omit<RestrictionView, 'can'> & { liftRequester: string | null }>(sql`
      SELECT r.id, r.instance_id AS "instanceId", s.id AS "submissionId", coalesce(nullif(s.metadata->>'title', ''), i.title) AS title,
             r.kind, r.state, r.basis, r.document_ref AS "documentRef", r.review_on::text AS "reviewOn",
             r.state = 'active' AND r.review_on <= ${today()}::date AS overdue, r.stopped_at IS NOT NULL AS stopped,
             q.full_name AS "requestedBy", r.requested_at AS "requestedAt", c.full_name AS "confirmedBy", d.full_name AS "decidedBy",
             r.decided_at AS "decidedAt", r.decision_note AS "decisionNote", l.full_name AS "liftRequestedBy", r.lift_requested_at AS "liftRequestedAt",
             r.lift_reason AS "liftReason", x.full_name AS "liftedBy", r.lifted_at AS "liftedAt", r.version, r.lift_requested_by AS "liftRequester"
        FROM repository.restriction r
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
        LEFT JOIN repository.submission s ON (s.tenant_id, s.instance_id) = (r.tenant_id, r.instance_id)
        JOIN iam.person q ON (q.tenant_id, q.id) = (r.tenant_id, r.requested_by)
        LEFT JOIN iam.person c ON (c.tenant_id, c.id) = (r.tenant_id, r.confirmed_by)
        LEFT JOIN iam.person d ON (d.tenant_id, d.id) = (r.tenant_id, r.decided_by)
        LEFT JOIN iam.person l ON (l.tenant_id, l.id) = (r.tenant_id, r.lift_requested_by)
        LEFT JOIN iam.person x ON (x.tenant_id, x.id) = (r.tenant_id, r.lifted_by)
       WHERE r.state = ANY (${[...IN_TAB[tab]]}::text[])
       ORDER BY CASE WHEN r.state = 'active' THEN r.review_on END, r.requested_at DESC, r.id LIMIT ${LIMIT}`);
    const [counts] = await tx.query<Record<Tab | 'overdue', number>>(sql`
      SELECT count(*) FILTER (WHERE state IN ('proposed','confirmed'))::int AS pending, count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state IN ('declined','cancelled','lifted'))::int AS closed,
             count(*) FILTER (WHERE state = 'active' AND review_on <= ${today()}::date)::int AS overdue
        FROM repository.restriction`);
    return {
      today: today(), counts: counts!,
      restrictions: rows.map(({ liftRequester, ...row }) => ({
        ...row,
        can: {
          decide: row.state === 'confirmed', change: row.state === 'active',
          requestLift: row.state === 'active' && !liftRequester, lift: row.state === 'active' && !!liftRequester && liftRequester !== me,
        },
      })),
    };
  }
}

function parse(body: Body): { kind: Kind; basis: string; documentRef: string; reviewOn: string } {
  const errors: Record<string, string> = {};
  const read = (key: string, max: number, message: string) => {
    const value = clean(body[key]);
    if (!value || value.length > max) errors[key] = message;
    return value;
  };
  if (body.kind !== 'fulltext' && body.kind !== 'hidden') errors.kind = 'Hãy chọn mức hạn chế';
  const basis = read('basis', 2000, 'Hãy ghi căn cứ, tối đa 2.000 ký tự');
  const documentRef = read('documentRef', 200, 'Hãy ghi số văn bản, tối đa 200 ký tự');
  const reviewOn = dateOf(body.reviewOn);
  if (!reviewOn || reviewOn <= today()) errors.reviewOn = 'Hãy chọn ngày xét lại, sau hôm nay';
  if (Object.keys(errors).length) throw invalid(errors);
  return { kind: body.kind as Kind, basis, documentRef, reviewOn: reviewOn as string };
}

/** Ngày có thật dạng YYYY-MM-DD, năm 1900 tới 2199. */
export function dateOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null;
}

const clean = (raw: unknown) => (typeof raw === 'string' ? raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim() : '');
function textOf(raw: unknown, key: string, { required = false, max = 2000 }: { required?: boolean; max?: number } = {}): string | null {
  const value = clean(raw);
  if (required && !value) throw invalid({ [key]: 'Hãy ghi rõ lý do hoặc căn cứ' });
  if (value.length > max) throw invalid({ [key]: `Tối đa ${max.toLocaleString('vi-VN')} ký tự` });
  return value || null;
}
const refuse = (message: string) => new ConflictException({ code: 'state', message });
const forbidden = () => new ForbiddenException({ code: 'restricted', message: 'Đề tài hạn chế: chỉ người có vai trò "Tài liệu hạn chế" xem và xử lý được.' });
