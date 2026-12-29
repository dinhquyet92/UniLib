import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { IllEvents } from '@unilib/contracts/events/ill';
import { actorOf, audit, invalid } from '../catalog/public.js';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { emitter } from '../events/public/emit.js';
import { Features } from '../events/public/features.js';
import { Notifier } from '../notification/public/notify.js';
import { type Citation, citationOf, fail, Form, isCode, type Kind, KINDS, librariesOf, type Raw, type Role, ROLES, type State, STATES } from './input.js';
import { letterOf, type SlipData } from './letter.js';
import { RECEIVED } from './templates.js';

export const FEATURE = 'ill';
/** Mỗi bạn đọc có tối đa chừng này yêu cầu chưa đóng. */
export const OPEN_LIMIT = 5;
const PAGE = 20;
const SELF_CANCELLED = 'Bạn đọc tự huỷ';

export const emit = emitter<IllEvents>();
export const ref = (id: string) => `ill-requests/${id}`;

type Action = 'approve' | 'ship' | 'receive' | 'return' | 'cancel';
const STEPS: Record<Action, { readonly from: readonly State[]; readonly to: State }> = {
  approve: { from: ['requested'], to: 'approved' },
  ship: { from: ['approved'], to: 'shipped' },
  receive: { from: ['shipped'], to: 'received' },
  return: { from: ['received'], to: 'returned' },
  cancel: { from: ['requested', 'approved'], to: 'cancelled' },
};

interface Row extends Record<string, unknown> {
  id: string; role: Role; kind: Kind; state: State; personId: string | null; libraryId: string | null; partnerId: string | null; itemId: string | null;
}
export interface MyIllRequest {
  readonly id: string; readonly kind: Kind; readonly state: State; readonly title: string; readonly author: string | null; readonly note: string | null;
  readonly createdAt: string; readonly dueAt: string | null; readonly reason: string | null; readonly closed: boolean; readonly overdue: boolean;
  /** Chỉ huỷ được khi thư viện chưa duyệt. */
  readonly cancellable: boolean;
}

/** Sổ yêu cầu liên thư viện (docs/dac-ta/ill-nhan-authority.md, mục 3.1). */
@Injectable()
export class IllRequests {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  // ------------------------------------------------------------------ bạn đọc
  /** person_id luôn có trong điều kiện: thủ thư liên thư viện cũng là bạn đọc, và RLS cho họ thấy yêu cầu của người khác. */
  mine(personId: string): Promise<{ readonly enabled: boolean; readonly limit: number; readonly requests: MyIllRequest[] }> {
    return this.db.transaction(async (tx) => {
      if (!(await this.features.isOn(FEATURE))) return { enabled: false, limit: OPEN_LIMIT, requests: [] };
      const requests = await tx.query<MyIllRequest & Record<string, unknown>>(sql`
        SELECT id, kind, state, title, author, note, created_at AS "createdAt", due_at AS "dueAt", reason, closed_at IS NOT NULL AS closed,
               closed_at IS NULL AND state = 'received' AND due_at < now() AS overdue, state = 'requested' AS cancellable
          FROM ill.request WHERE person_id = ${personId} ORDER BY closed_at IS NOT NULL, id DESC LIMIT 100`);
      return { enabled: true, limit: OPEN_LIMIT, requests: requests.map((row) => ({ ...row, overdue: row.overdue ?? false })) };
    });
  }

  ask(personId: string, body: Raw): Promise<{ readonly id: string }> {
    const form = new Form(body);
    const kind = form.one('kind', KINDS);
    const key = form.key();
    const citation = citationOf(form);
    form.done();
    return this.db.transaction(async (tx) => {
      if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
      // Xếp hàng theo người, để hai yêu cầu gửi cùng lúc không cùng lọt qua hạn mức.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended('ill.person:' || ${tx.tenantId}::text || ${personId}::text, 0))`);
      const again = await this.seen(tx, key, { role: 'borrower', kind, personId, title: citation.title });
      if (again) return again;
      const [open] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM ill.request WHERE person_id = ${personId} AND closed_at IS NULL`);
      if ((open?.n ?? 0) >= OPEN_LIMIT) throw fail('open_limit');
      return this.insert(tx, { role: 'borrower', kind, personId, libraryId: null, partnerId: null, key, citation }, null);
    });
  }

  cancelMine(personId: string, id: string): Promise<{ readonly state: 'cancelled' }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ state: State }>(sql`SELECT state FROM ill.request WHERE id = ${id} AND person_id = ${personId} FOR UPDATE`);
      if (!row) throw new NotFoundException('Không có yêu cầu này');
      if (row.state !== 'requested') throw fail('bad_transition');
      await tx.query(sql`UPDATE ill.request SET state = 'cancelled', reason = ${SELF_CANCELLED}, closed_at = now() WHERE id = ${id}`);
      await this.log(tx, id, 'cancelled', null);
      return { state: 'cancelled' as const };
    });
  }

  // ------------------------------------------------------------------ thủ thư
  list(user: Principal, query: Raw) {
    const role = ROLES.find((value) => value === query.role) ?? null;
    const state = STATES.find((value) => value === query.state) ?? null;
    const filter = new Form(query);
    const libraryId = filter.id('libraryId');
    const partnerId = filter.id('partnerId');
    filter.done();
    const page = Math.min(Math.max(Math.trunc(Number(query.page)) || 1, 1), 10_000);
    const mine = librariesOf(user);
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Record<string, unknown> & { feeAmount: string | null; total: number }>(sql`
        SELECT r.id, r.role, r.kind, r.state, r.title, r.author, r.library_id AS "libraryId", l.name AS library, r.partner_id AS "partnerId", p.name AS partner,
               b.full_name AS "personName", b.external_id AS "personCode", r.needed_by::text AS "neededBy", r.due_at AS "dueAt", r.fee_amount AS "feeAmount",
               r.created_at AS "createdAt", r.closed_at IS NOT NULL AS closed,
               coalesce(r.closed_at IS NULL AND r.state IN ('shipped','received') AND r.due_at < now(), false) AS overdue, count(*) OVER ()::int AS total
          FROM ill.request r
          LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
          LEFT JOIN ill.partner p ON (p.tenant_id, p.id) = (r.tenant_id, r.partner_id)
          LEFT JOIN iam.person b ON (b.tenant_id, b.id) = (r.tenant_id, r.person_id)
         WHERE (${mine}::uuid[] IS NULL OR r.library_id IS NULL OR r.library_id = ANY (${mine}::uuid[]))
           AND (${role}::text IS NULL OR r.role = ${role}) AND (${state}::text IS NULL OR r.state = ${state})
           AND (${libraryId}::uuid IS NULL OR r.library_id = ${libraryId}) AND (${partnerId}::uuid IS NULL OR r.partner_id = ${partnerId})
         ORDER BY overdue DESC, closed, r.id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
      const [open] = await tx.query<{ borrower: number; lender: number }>(sql`
        SELECT count(*) FILTER (WHERE role = 'borrower')::int AS borrower, count(*) FILTER (WHERE role = 'lender')::int AS lender FROM ill.request
         WHERE closed_at IS NULL AND (${mine}::uuid[] IS NULL OR library_id IS NULL OR library_id = ANY (${mine}::uuid[]))`);
      return {
        enabled: await this.features.isOn(FEATURE), page, pageSize: PAGE, total: rows[0]?.total ?? 0, open,
        libraries: await this.libraries(tx, mine),
        requests: rows.map(({ total: _, feeAmount, ...row }) => ({ ...row, feeAmount: feeAmount === null ? null : Number(feeAmount) })),
      };
    });
  }

  detail(user: Principal, id: string) {
    const mine = librariesOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Record<string, unknown> & { feeAmount: string | null }>(sql`
        SELECT r.id, r.role, r.kind, r.state, r.title, r.author, r.isbn, r.issn, r.citation, r.pages, r.note, r.reason, r.needed_by::text AS "neededBy",
               r.library_id AS "libraryId", l.name AS library, r.partner_id AS "partnerId", p.name AS partner, b.full_name AS "personName", b.external_id AS "personCode",
               r.due_at AS "dueAt", r.fee_amount AS "feeAmount", r.fee_note AS "feeNote", r.created_at AS "createdAt", r.closed_at IS NOT NULL AS closed,
               coalesce(r.closed_at IS NULL AND r.state IN ('shipped','received') AND r.due_at < now(), false) AS overdue,
               r.anonymized_at IS NOT NULL AS anonymized, i.barcode, i.call_number AS "callNumber"
          FROM ill.request r
          LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
          LEFT JOIN ill.partner p ON (p.tenant_id, p.id) = (r.tenant_id, r.partner_id)
          LEFT JOIN iam.person b ON (b.tenant_id, b.id) = (r.tenant_id, r.person_id)
          LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (r.tenant_id, r.item_id)
         WHERE r.id = ${id} AND (${mine}::uuid[] IS NULL OR r.library_id IS NULL OR r.library_id = ANY (${mine}::uuid[]))`);
      if (!row) throw new NotFoundException('Không có yêu cầu này');
      const events = await tx.query(sql`
        SELECT e.state, e.actor_kind AS "actorKind", p.full_name AS by, e.at FROM ill.event e
          LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (e.tenant_id, e.actor_id) WHERE e.request_id = ${id} ORDER BY e.id`);
      return { ...row, feeAmount: row.feeAmount === null ? null : Number(row.feeAmount), events, libraries: await this.libraries(tx, mine) };
    });
  }

  create(user: Principal, body: Raw): Promise<{ readonly id: string }> {
    const actor = actorOf(user);
    const mine = librariesOf(user);
    const form = new Form(body);
    const role = form.one('role', ROLES);
    const kind = form.one('kind', KINDS);
    const key = form.key();
    const citation = citationOf(form);
    const partnerId = form.id('partnerId', role === 'lender' ? 'Hãy chọn thư viện muốn mượn' : undefined);
    const libraryId = form.id('libraryId') ?? (mine?.length === 1 ? (mine[0] as string) : form.wrong('libraryId', 'Hãy chọn cơ sở xử lý'));
    const personCode = role === 'borrower' ? form.text('personCode', 64, 'Hãy nhập mã bạn đọc') : null;
    form.done();
    return this.db.transaction(async (tx) => {
      if (!(await this.features.isOn(FEATURE))) throw fail('feature_off');
      const [person] = personCode ? await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE external_id = ${personCode} AND status = 'active'`) : [];
      if (personCode && !person) throw invalid({ personCode: 'Không có bạn đọc đang hoạt động mang mã này' });
      await this.checkLibrary(tx, mine, libraryId as string);
      if (partnerId) await this.checkPartner(tx, partnerId);
      const personId = person?.id ?? null;
      // Gửi lại đúng yêu cầu cũ, kể cả hai lần cùng lúc, thì nhận lại mã cũ.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended('ill.key:' || ${tx.tenantId}::text || ${key}::text, 0))`);
      return (await this.seen(tx, key, { role, kind, personId, title: citation.title }))
        ?? this.insert(tx, { role, kind, personId, libraryId, partnerId, key, citation }, actor);
    });
  }

  approve(user: Principal, id: string, body: Raw) {
    const form = new Form(body);
    const [partnerId, libraryId, barcode] = [form.id('partnerId'), form.id('libraryId'), form.text('barcode', 64)];
    form.done();
    return this.act(user, id, 'approve', async (tx, request) => {
      const mine = librariesOf(user);
      const partner = partnerId ?? request.partnerId;
      const library = libraryId ?? request.libraryId ?? (mine?.length === 1 ? (mine[0] as string) : null);
      if (!partner) throw invalid({ partnerId: 'Hãy chọn thư viện đối tác' });
      if (!library) throw invalid({ libraryId: 'Hãy chọn cơ sở xử lý' });
      if (partner !== request.partnerId) await this.checkPartner(tx, partner);
      if (library !== request.libraryId) await this.checkLibrary(tx, mine, library);
      const itemId = barcode ? await this.item(tx, request, mine, barcode) : null;
      await tx.query(sql`UPDATE ill.request SET state = 'approved', partner_id = ${partner}, library_id = ${library}, item_id = ${itemId} WHERE id = ${id}`);
    });
  }

  ship(user: Principal, id: string, body: Raw) {
    const form = new Form(body);
    const [barcode, due] = [form.text('barcode', 64), form.day('dueAt')];
    form.done();
    return this.act(user, id, 'ship', async (tx, request) => {
      const itemId = barcode ? await this.item(tx, request, librariesOf(user), barcode) : request.itemId;
      if (request.role === 'lender' && request.kind === 'loan' && !itemId) throw invalid({ barcode: 'Hãy quét mã vạch cuốn gửi đi' });
      await tx.query(sql`UPDATE ill.request SET state = 'shipped', item_id = ${itemId} WHERE id = ${id}`);
      await this.setDue(tx, id, due);
    });
  }

  receive(user: Principal, id: string, body: Raw) {
    const form = new Form(body);
    const due = form.day('dueAt');
    form.done();
    return this.act(user, id, 'receive', async (tx, { role, kind, personId }) => {
      await tx.query(sql`UPDATE ill.request SET state = 'received', closed_at = CASE WHEN ${kind}::text = 'copy' THEN now() END WHERE id = ${id}`);
      await this.setDue(tx, id, due);
      if (role !== 'borrower' || !personId) return;
      await emit(tx, 'vn.edu.unilib.ill.received.v1', ref(id), { requestId: id, personId });
      await this.notifier.send({ personId, template: RECEIVED, data: {}, ref: ref(id) });
    });
  }

  giveBack(user: Principal, id: string) {
    return this.act(user, id, 'return', async (tx) => {
      await tx.query(sql`UPDATE ill.request SET state = 'returned', closed_at = now() WHERE id = ${id}`);
      await this.notifier.cancel(ref(id));
    });
  }

  cancel(user: Principal, id: string, body: Raw) {
    const form = new Form(body);
    const reason = form.text('reason', 500, 'Hãy ghi lý do');
    form.done();
    // Lý do bạn đọc thấy được, và được xoá khi ẩn danh, nên không chép vào nhật ký kiểm toán.
    return this.act(user, id, 'cancel', async (tx) => {
      await tx.query(sql`UPDATE ill.request SET state = 'cancelled', reason = ${reason}, closed_at = now() WHERE id = ${id}`);
    });
  }

  setFee(user: Principal, id: string, body: Raw) {
    const actor = actorOf(user);
    const form = new Form(body);
    const [amount, note] = [form.amount('amount'), form.text('note', 500)];
    form.done();
    return this.db.transaction(async (tx) => {
      await this.take(tx, user, id);
      await tx.query(sql`UPDATE ill.request SET fee_amount = ${amount}, fee_note = ${note} WHERE id = ${id}`);
      await audit(tx, actor, 'ill.request.fee', ref(id), { amount });
      return { amount, note };
    });
  }

  /** Dữ liệu phiếu in và thư mẫu. Không có tên hay mã bạn đọc, vì cả hai đi ra ngoài trường. */
  slip(user: Principal, id: string) {
    const mine = librariesOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Record<string, unknown> & { partnerName: string | null; partnerEmail: string | null; partnerAddress: string | null; fee: string | null }>(sql`
        SELECT upper(right(r.id::text, 8)) AS code, r.role, r.kind, r.title, r.author, r.isbn, r.issn, r.citation, r.pages, r.needed_by::text AS "neededBy",
               (r.due_at AT TIME ZONE coalesce(l.timezone, 'Asia/Ho_Chi_Minh'))::date::text AS "dueOn", r.fee_amount AS fee, i.barcode, i.call_number AS "callNumber",
               coalesce(l.name ->> 'vi', l.code, '') AS library, p.name AS "partnerName", p.email AS "partnerEmail", p.address AS "partnerAddress",
               coalesce((SELECT school_name ->> 'vi' FROM platform.brand WHERE status = 'published'), (SELECT name FROM tenancy.my_tenant)) AS school
          FROM ill.request r
          LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
          LEFT JOIN ill.partner p ON (p.tenant_id, p.id) = (r.tenant_id, r.partner_id)
          LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (r.tenant_id, r.item_id)
         WHERE r.id = ${id} AND (${mine}::uuid[] IS NULL OR r.library_id IS NULL OR r.library_id = ANY (${mine}::uuid[]))`);
      if (!row) throw new NotFoundException('Không có yêu cầu này');
      const { partnerName, partnerEmail, partnerAddress, fee, ...rest } = row;
      const slip = {
        ...rest, fee: fee === null ? null : Number(fee), partner: partnerName === null ? null : { name: partnerName, email: partnerEmail, address: partnerAddress },
      } as unknown as SlipData;
      return { ...slip, letter: letterOf(slip) };
    });
  }

  // ------------------------------------------------------------------ dùng chung
  /** Khoá yêu cầu rồi mới xét: hai thủ thư bấm cùng lúc thì người sau nhận 409 (cùng cách Transfers.act). */
  private act(user: Principal, id: string, action: Action, job: (tx: Tx, request: Row) => Promise<void>): Promise<{ readonly state: State }> {
    const actor = actorOf(user);
    const { from, to } = STEPS[action];
    return this.db.transaction(async (tx) => {
      const request = await this.take(tx, user, id);
      if (!from.includes(request.state) || (action === 'return' && request.kind === 'copy')) throw fail('bad_transition');
      await job(tx, request);
      await this.log(tx, id, to, actor);
      await audit(tx, actor, `ill.request.${action}`, ref(id), { role: request.role, kind: request.kind });
      return { state: to };
    }).catch(translate);
  }

  private async take(tx: Tx, user: Principal, id: string): Promise<Row> {
    const mine = librariesOf(user);
    const [row] = await tx.query<Row>(sql`
      SELECT id, role, kind, state, person_id AS "personId", library_id AS "libraryId", partner_id AS "partnerId", item_id AS "itemId"
        FROM ill.request WHERE id = ${id} AND (${mine}::uuid[] IS NULL OR library_id IS NULL OR library_id = ANY (${mine}::uuid[])) FOR UPDATE`);
    if (!row) throw new NotFoundException('Không có yêu cầu này');
    return row;
  }

  private log(tx: Tx, id: string, state: State, staff: string | null) {
    return tx.query(sql`INSERT INTO ill.event (request_id, state, actor_kind, actor_id) VALUES (${id}, ${state}, ${staff ? 'staff' : 'reader'}, ${staff})`);
  }

  private async seen(tx: Tx, key: string, same: { role: Role; kind: Kind; personId: string | null; title: string }): Promise<{ readonly id: string } | null> {
    const [row] = await tx.query<{ id: string; same: boolean }>(sql`
      SELECT id, role = ${same.role} AND kind = ${same.kind} AND title = ${same.title} AND person_id IS NOT DISTINCT FROM ${same.personId}::uuid AS same
        FROM ill.request WHERE request_key = ${key}`);
    if (!row) return null;
    if (!row.same) throw fail('key_reused');
    return { id: row.id };
  }

  private async insert(
    tx: Tx, request: { role: Role; kind: Kind; personId: string | null; libraryId: string | null; partnerId: string | null; key: string; citation: Citation }, staff: string | null,
  ): Promise<{ readonly id: string }> {
    const { role, kind, personId, libraryId, partnerId, key, citation: c } = request;
    const [row] = await tx.query<{ id: string }>(sql`
      INSERT INTO ill.request (role, kind, person_id, library_id, partner_id, request_key, title, author, isbn, issn, citation, pages, note, needed_by)
      VALUES (${role}, ${kind}, ${personId}, ${libraryId}, ${partnerId}, ${key}, ${c.title}, ${c.author}, ${c.isbn}, ${c.issn}, ${c.citation}, ${c.pages}, ${c.note}, ${c.neededBy})
      ON CONFLICT (tenant_id, request_key) DO NOTHING RETURNING id`);
    if (!row) throw fail('key_reused'); // khoá của người khác, RLS không cho thấy
    await this.log(tx, row.id, 'requested', staff);
    if (staff) await audit(tx, staff, 'ill.request.create', ref(row.id), { role, kind });
    if (personId) await emit(tx, 'vn.edu.unilib.ill.requested.v1', ref(row.id), { requestId: row.id, personId });
    return { id: row.id };
  }

  /** Hạn trả là hết ngày đã chọn, theo giờ của cơ sở. Không nhập thì giữ hạn cũ; yêu cầu bản sao không có hạn. */
  private async setDue(tx: Tx, id: string, day: string | null): Promise<void> {
    if (!day) return;
    await tx.query(sql`
      UPDATE ill.request r SET due_at = ((${day}::date + 1)::timestamp AT TIME ZONE l.timezone) - interval '1 second'
        FROM iam.library l WHERE r.id = ${id} AND r.kind = 'loan' AND (l.tenant_id, l.id) = (r.tenant_id, r.library_id)`);
  }

  private async item(tx: Tx, request: Row, mine: string[] | null, barcode: string): Promise<string> {
    if (request.role !== 'lender' || request.kind !== 'loan') throw invalid({ barcode: 'Chỉ chọn bản in khi cho thư viện khác mượn sách' });
    const [item] = await tx.query<{ id: string; libraryId: string; condition: string; loanType: string }>(sql`
      SELECT id, library_id AS "libraryId", condition, loan_type AS "loanType" FROM catalog.item WHERE barcode = ${barcode}`);
    if (!item) throw invalid({ barcode: 'Không có mã vạch này trong hệ thống' });
    if (mine && !mine.includes(item.libraryId)) throw fail('wrong_library', 403);
    if (item.condition !== 'normal' || item.loanType === 'reference') throw invalid({ barcode: 'Cuốn này không cho mượn về (chỉ đọc tại chỗ, đang sửa, mất hoặc đã thanh lý)' });
    return item.id;
  }

  private libraries(tx: Tx, mine: string[] | null) {
    return tx.query<{ id: string; name: Record<string, string> }>(sql`
      SELECT id, name FROM iam.library WHERE ${mine}::uuid[] IS NULL OR id = ANY (${mine}::uuid[]) ORDER BY code`);
  }
  private async checkLibrary(tx: Tx, mine: string[] | null, id: string): Promise<void> {
    if (mine && !mine.includes(id)) throw fail('wrong_library', 403);
    const [found] = await tx.query(sql`SELECT 1 AS found FROM iam.library WHERE id = ${id}`);
    if (!found) throw invalid({ libraryId: 'Không có cơ sở này' });
  }
  private async checkPartner(tx: Tx, id: string): Promise<void> {
    const [found] = await tx.query(sql`SELECT 1 AS found FROM ill.partner WHERE id = ${id} AND active`);
    if (!found) throw invalid({ partnerId: 'Đối tác này không có hoặc đã ngừng trao đổi' });
  }
}

/** CSDL chặn vì cuốn sách đang bận: báo bằng mã để màn hình nói đúng lý do. */
function translate(error: unknown): never {
  const { code, detail, constraint } = error as { code?: string; detail?: string; constraint?: string };
  if (code === 'UL206' && isCode(detail)) throw fail(detail);
  if (code === '23505' && constraint === 'one_open_ill_per_item') throw fail('lent_out');
  throw error;
}
