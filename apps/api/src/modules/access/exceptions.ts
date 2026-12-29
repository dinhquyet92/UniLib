import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public/audit.js';
import { actorOf, invalid } from '../catalog/public/input.js';
import { today } from './online-access.js';
import type { PolicySettings } from './policy-settings.js';

/** Vai trò ghi loại đã được pháp chế duyệt, duyệt và thu hồi từng căn cứ. */
export const OFFICER = 'copyright_officer';
export const KINDS = ['preservation', 'partial_copy', 'library_network', 'accessible'] as const;
export type ExceptionKind = (typeof KINDS)[number];
export const TABS = ['pending', 'approved', 'closed', 'review'] as const;
export type Tab = (typeof TABS)[number];
const LIMIT = 200;
const MASK = 'Tài liệu hạn chế';

export interface KindView {
  readonly kind: ExceptionKind;
  /** null: pháp chế chưa duyệt, không chọn được. */
  readonly documentRef: string | null;
  readonly active: boolean;
  readonly approvedAt: string | null;
}
export interface ExceptionView {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly kind: ExceptionKind;
  readonly state: 'proposed' | 'approved' | 'declined' | 'revoked';
  readonly checkedBy: string;
  readonly checkedOn: string;
  readonly evidence: string;
  readonly copies: number | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly revokedBy: string | null;
  readonly revokedAt: string | null;
  readonly revokeReason: string | null;
  readonly version: number;
  readonly can: { readonly decide: boolean; readonly revoke: boolean };
}
/** Tài liệu đang mở với căn cứ ngoại lệ mà chưa có căn cứ đủ điều kiện, thường là khai từ trước. Hệ thống không tự đóng. */
export interface LegacyView {
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly level: string;
  readonly licenceName: string;
  readonly concurrentLimit: number | null;
}
export interface ExceptionList {
  readonly today: string;
  readonly officer: boolean;
  readonly kinds: KindView[];
  readonly counts: Readonly<Record<Tab, number>>;
  readonly exceptions: ExceptionView[];
  readonly review: LegacyView[];
}
type Body = Record<string, unknown>;
interface Row {
  readonly objectId: string;
  readonly instanceId: string;
  readonly state: ExceptionView['state'];
  readonly checkedById: string;
  readonly version: number;
}

/**
 * Căn cứ ngoại lệ bản quyền của tài liệu số (docs/dac-ta/phap-ly-vn.md, mục 3.10). Khai và duyệt là hai người. Duyệt căn cứ không
 * mở gì; người biên mục đặt quyền đọc sau, và CSDL (39-licence-exception.sql) từ chối nếu mức đọc vượt điều kiện của loại đã duyệt.
 */
@Injectable()
export class Exceptions {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(tab: Tab, user: Principal): Promise<ExceptionList> {
    return this.db.transaction((tx) => this.read(tx, tab, user));
  }

  /** Tài liệu số của một biểu ghi, để chọn khi khai căn cứ. */
  documents(instanceId: string): Promise<{ instanceId: string; title: string; documents: { objectId: string; label: string }[] }> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query<{ title: string }>(sql`
        SELECT title FROM catalog.instance WHERE id = ${instanceId} AND NOT repository.is_masked(tenant_id, id) AND NOT repository.is_hidden(tenant_id, id)`);
      if (!found) throw new NotFoundException();
      const documents = await tx.query<{ objectId: string; label: string }>(sql`
        SELECT id AS "objectId", label FROM repository.digital_object WHERE instance_id = ${instanceId} ORDER BY created_at, id`);
      return { instanceId, title: found.title, documents };
    });
  }

  /** Người khai xác nhận điều kiện chung và ghi mình là người tra thị trường. */
  propose(body: Body, user: Principal): Promise<ExceptionList> {
    const me = actorOf(user);
    if (!mayPropose(user)) throw new ForbiddenException('Tài liệu số dùng chung cả trường. Hãy nhờ người phụ trách biên mục toàn trường.');
    const errors: Record<string, string> = {};
    if (typeof body.objectId !== 'string' || !UUID.test(body.objectId)) errors.objectId = 'Hãy chọn tài liệu số';
    const kind = body.kind as ExceptionKind;
    if (!KINDS.includes(kind)) errors.kind = 'Hãy chọn đúng một loại ngoại lệ';
    const checkedOn = dayOf(body.checkedOn);
    if (!checkedOn || checkedOn > today()) errors.checkedOn = 'Hãy nhập ngày tra thị trường, không sau hôm nay';
    const evidence = clean(body.evidence);
    if (!evidence || evidence.length > 2000) errors.evidence = 'Hãy ghi đã tra ở đâu và thấy gì, tối đa 2.000 ký tự';
    let copies: number | null = null;
    if (kind === 'library_network') {
      if (!Number.isInteger(body.copies) || (body.copies as number) < 1 || (body.copies as number) > 100_000) errors.copies = 'Hãy nhập số bản các thư viện nắm giữ, từ 1';
      else copies = body.copies as number;
    } else if (body.copies !== undefined && body.copies !== null) errors.copies = 'Chỉ khai số bản khi liên thông giữa các thư viện';
    if (body.confirmed !== true) errors.confirmed = 'Hãy xác nhận đủ các điều kiện chung';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [object] = await tx.query<{ instanceId: string }>(sql`
        SELECT instance_id AS "instanceId" FROM repository.digital_object
         WHERE id = ${body.objectId as string} AND NOT repository.is_hidden(tenant_id, instance_id) FOR UPDATE`);
      if (!object) throw invalid({ objectId: 'Không tìm thấy tài liệu số này' });
      const [allowed] = await tx.query(sql`SELECT 1 FROM access.exception_kind WHERE kind = ${kind} AND active`);
      if (!allowed) throw invalid({ kind: 'Pháp chế của trường chưa duyệt loại này nên chưa dùng được' });
      const [open] = await tx.query(sql`
        SELECT 1 FROM access.licence_exception WHERE digital_object_id = ${body.objectId as string} AND state IN ('proposed','approved')`);
      if (open) throw refuse('Tài liệu này đã có căn cứ đang chờ hoặc đã duyệt. Mỗi tài liệu chỉ dùng một loại.');
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO access.licence_exception (digital_object_id, kind, market_checked_by, market_checked_on, market_evidence, copies)
        VALUES (${body.objectId as string}, ${kind}, ${me}, ${checkedOn}, ${evidence}, ${copies}) RETURNING id`);
      await audit(tx, me, 'access.exception.propose', object.instanceId, { exceptionId: row!.id, objectId: body.objectId, kind, copies });
      return this.read(tx, 'pending', user);
    });
  }

  decide(id: string, body: Body, user: Principal): Promise<ExceptionList> {
    const me = actorOf(user);
    const { decision } = body;
    if (decision !== 'approve' && decision !== 'decline') throw invalid({ decision: 'Hãy chọn duyệt hoặc không duyệt' });
    const note = clean(body.note) || null;
    if ((decision === 'decline' && !note) || (note && note.length > 2000)) throw invalid({ note: 'Hãy ghi rõ lý do, tối đa 2.000 ký tự' });
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state !== 'proposed') throw refuse('Căn cứ này không còn chờ duyệt');
      if (row.checkedById === me) throw new ForbiddenException({ code: 'two_people', message: 'Người tra thị trường không tự duyệt được. Hãy nhờ người khác có cùng vai trò.' });
      if (decision === 'approve') {
        const [allowed] = await tx.query(sql`
          SELECT 1 FROM access.exception_kind k JOIN access.licence_exception e ON (e.tenant_id, e.kind) = (k.tenant_id, k.kind) WHERE e.id = ${id} AND k.active`);
        if (!allowed) throw refuse('Loại ngoại lệ này đã ngừng dùng');
      }
      await tx.query(sql`
        UPDATE access.licence_exception
           SET state = ${decision === 'approve' ? 'approved' : 'declined'}, decided_by = ${me}, decided_at = now(), decision_note = ${note}, version = version + 1
         WHERE id = ${id}`);
      await audit(tx, me, `access.exception.${decision}`, row.instanceId, { exceptionId: id, objectId: row.objectId });
      return this.read(tx, 'pending', user);
    });
  }

  /** Thu hồi, ví dụ khi tác phẩm đã có bản số trên thị trường. Tài liệu đang mở nhờ căn cứ này thì đóng trong cùng giao dịch. */
  revoke(id: string, body: Body, user: Principal): Promise<ExceptionList> {
    const me = actorOf(user);
    const reason = clean(body.reason);
    if (!reason || reason.length > 2000) throw invalid({ reason: 'Hãy ghi lý do thu hồi, tối đa 2.000 ký tự' });
    return this.db.transaction(async (tx) => {
      const row = await this.locked(tx, id, body.version);
      if (row.state !== 'approved') throw refuse('Căn cứ này không còn hiệu lực');
      const closed = await tx.query(sql`
        UPDATE access.policy p SET level = 'closed', version = p.version + 1 FROM access.licence l
         WHERE (l.tenant_id, l.id) = (p.tenant_id, p.licence_id) AND l.basis = 'statutory_exception'
           AND p.digital_object_id = ${row.objectId} AND p.level <> 'closed' RETURNING p.id`);
      await tx.query(sql`
        UPDATE access.licence_exception SET state = 'revoked', revoked_by = ${me}, revoked_at = now(), revoke_reason = ${reason}, version = version + 1
         WHERE id = ${id}`);
      await audit(tx, me, 'access.exception.revoke', row.instanceId, { exceptionId: id, objectId: row.objectId, closed: closed.length });
      return this.read(tx, 'approved', user);
    });
  }

  /** Ghi việc pháp chế duyệt một loại, hoặc ngừng dùng loại đó. Ngừng dùng không đóng tài liệu nào, chỉ đưa vào danh sách rà lại. */
  setKind(kind: string, body: Body, user: Principal): Promise<ExceptionList> {
    const me = actorOf(user);
    if (!KINDS.includes(kind as never)) throw new NotFoundException();
    const documentRef = clean(body.documentRef);
    const errors: Record<string, string> = {};
    if (!documentRef || documentRef.length > 200) errors.documentRef = 'Hãy ghi số văn bản duyệt của pháp chế, tối đa 200 ký tự';
    if (typeof body.active !== 'boolean') errors.active = 'Hãy chọn đang dùng hay ngừng dùng';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO access.exception_kind (kind, document_ref, active, approved_by) VALUES (${kind}, ${documentRef}, ${body.active as boolean}, ${me})
        ON CONFLICT (tenant_id, kind) DO UPDATE SET document_ref = EXCLUDED.document_ref, active = EXCLUDED.active, approved_by = EXCLUDED.approved_by, approved_at = now()`);
      await audit(tx, me, 'access.exception.kind', `exception_kind:${kind}`, { documentRef, active: body.active });
      return this.read(tx, 'pending', user);
    });
  }

  // ---------------------------------------------------------------- phần trong

  /** Khoá tài liệu số trước, như lúc đổi quyền đọc, nên không ai mở được giữa lúc thu hồi. */
  private async locked(tx: Tx, id: string, version: unknown): Promise<Row> {
    await tx.query(sql`
      SELECT 1 FROM repository.digital_object WHERE id = (SELECT digital_object_id FROM access.licence_exception WHERE id = ${id}) FOR UPDATE`);
    const [row] = await tx.query<Row & Record<string, unknown>>(sql`
      SELECT e.digital_object_id AS "objectId", o.instance_id AS "instanceId", e.state, e.market_checked_by AS "checkedById", e.version
        FROM access.licence_exception e JOIN repository.digital_object o ON (o.tenant_id, o.id) = (e.tenant_id, e.digital_object_id) WHERE e.id = ${id}`);
    if (!row) throw new NotFoundException();
    if (!Number.isInteger(version)) throw invalid({ version: 'Thiếu số phiên bản' });
    if (row.version !== version) throw new ConflictException({ code: 'conflict', message: 'Người khác vừa thay đổi căn cứ này. Chưa lưu gì của bạn.' });
    return row;
  }

  private async read(tx: Tx, tab: Tab, user: Principal): Promise<ExceptionList> {
    const me = actorOf(user);
    const officer = user.roles.some(({ role }) => role === OFFICER);
    const states = { pending: ['proposed'], approved: ['approved'], closed: ['declined', 'revoked'], review: [] }[tab];
    const exceptions = await tx.query<Omit<ExceptionView, 'can'> & { checkedById: string }>(sql`
      SELECT e.id, e.digital_object_id AS "objectId", o.instance_id AS "instanceId", e.kind, e.state,
             CASE WHEN m.masked THEN ${MASK} ELSE i.title END AS title, CASE WHEN m.masked THEN '' ELSE o.label END AS label,
             c.full_name AS "checkedBy", e.market_checked_by AS "checkedById", e.market_checked_on::text AS "checkedOn",
             CASE WHEN m.masked THEN '' ELSE e.market_evidence END AS evidence, e.copies,
             d.full_name AS "decidedBy", e.decided_at AS "decidedAt", CASE WHEN NOT m.masked THEN e.decision_note END AS "decisionNote",
             r.full_name AS "revokedBy", e.revoked_at AS "revokedAt", CASE WHEN NOT m.masked THEN e.revoke_reason END AS "revokeReason", e.version
        FROM access.licence_exception e
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (e.tenant_id, e.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
        CROSS JOIN LATERAL (SELECT repository.is_masked(i.tenant_id, i.id) AS masked) m
        JOIN iam.person c ON (c.tenant_id, c.id) = (e.tenant_id, e.market_checked_by)
        LEFT JOIN iam.person d ON (d.tenant_id, d.id) = (e.tenant_id, e.decided_by)
        LEFT JOIN iam.person r ON (r.tenant_id, r.id) = (e.tenant_id, e.revoked_by)
       WHERE e.state = ANY (${states}::text[]) ORDER BY e.created_at DESC, e.id LIMIT ${LIMIT}`);
    const review = await tx.query<LegacyView & Record<string, unknown>>(sql`
      SELECT p.digital_object_id AS "objectId", o.instance_id AS "instanceId", CASE WHEN repository.is_masked(i.tenant_id, i.id) THEN ${MASK} ELSE i.title END AS title,
             CASE WHEN repository.is_masked(i.tenant_id, i.id) THEN '' ELSE o.label END AS label, p.level, l.name AS "licenceName", l.concurrent_limit AS "concurrentLimit"
        FROM access.policy p
        JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
       WHERE l.basis = 'statutory_exception' AND p.level <> 'closed'
         AND NOT access.exception_covers(p.tenant_id, p.digital_object_id, p.level, l.concurrent_limit)
       ORDER BY 3, o.id`);
    const [counts] = await tx.query<Record<Exclude<Tab, 'review'>, number>>(sql`
      SELECT count(*) FILTER (WHERE state = 'proposed')::int AS pending, count(*) FILTER (WHERE state = 'approved')::int AS approved,
             count(*) FILTER (WHERE state IN ('declined','revoked'))::int AS closed FROM access.licence_exception`);
    const kinds = new Map((await tx.query<KindView & Record<string, unknown>>(sql`
      SELECT kind, document_ref AS "documentRef", active, approved_at AS "approvedAt" FROM access.exception_kind`)).map((row) => [row.kind, row]));
    return {
      today: today(), officer,
      kinds: KINDS.map((kind) => kinds.get(kind) ?? { kind, documentRef: null, active: false, approvedAt: null }),
      counts: { ...counts!, review: review.length },
      exceptions: exceptions.map(({ checkedById, ...row }) => ({
        ...row, can: { decide: officer && row.state === 'proposed' && checkedById !== me, revoke: officer && row.state === 'approved' },
      })),
      review: tab === 'review' ? review.slice(0, LIMIT) : [],
    };
  }
}

/** Báo cho rõ trước khi CSDL từ chối. Gọi trước mọi lần mở hay đổi quyền đọc. */
export async function assertException(tx: Tx, objectId: string, { basis, level, concurrentLimit }: PolicySettings): Promise<void> {
  if (basis !== 'statutory_exception' || level === 'closed') return;
  const [row] = await tx.query<{ ok: boolean }>(sql`
    SELECT access.exception_covers(tenancy.current_tenant(), ${objectId}, ${level}, ${concurrentLimit}::int) AS ok`);
  if (row?.ok) return;
  throw new ConflictException({
    code: 'exception',
    message: 'Tài liệu chưa có căn cứ ngoại lệ bản quyền đủ điều kiện cho mức đọc này: cần căn cứ liên thông thư viện đã duyệt, và số người đọc cùng lúc không quá số bản nắm giữ. Khai ở mục "Ngoại lệ bản quyền".',
  });
}

/** Như bản đọc online: tài liệu số dùng chung cả trường nên biên mục viên phải ở phạm vi toàn trường. */
const mayPropose = ({ roles }: Principal) => roles.some(({ role, libraryId }) => role === OFFICER || role === 'repository_manager' || (role === 'cataloger' && libraryId === null));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const clean = (raw: unknown) => (typeof raw === 'string' ? raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim() : '');
function dayOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(raw)) return null;
  const time = Date.parse(raw);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(raw) ? raw : null;
}
const refuse = (message: string) => new ConflictException({ code: 'state', message });
