import { recordConsent } from '../privacy/public/consent.js';
import { ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { requestIp } from '../../http/request-context.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { DeskCatalog, actorOf, audit, invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { dueAt, lateDays } from './calendar.js';
import { once } from './idempotency.js';
import { emit } from './emit.js';
import { OVERRIDABLE, permit, use } from './permits.js';
import type { LedgerEntry, Posted } from './public/ledger.js';
import type { CirculationActor, PatronRef, Refusal } from './public/loans.js';
import { AFFILIATIONS, fineFor, LOAN_TYPES, pickRule, type Rule } from './rules.js';

export type { Refusal };

export const MESSAGES: Record<Refusal, string> = {
  patron_inactive: 'Hồ sơ bạn đọc đang bị khoá hoặc đã rời trường',
  no_affiliation: 'Bạn đọc không còn thuộc nhóm nào của trường (hết hạn thẻ)',
  has_debt: 'Bạn đọc còn nợ phí, cần nộp trước khi mượn',
  has_overdue: 'Bạn đọc đang có sách quá hạn, cần trả trước khi mượn',
  limit_reached: 'Bạn đọc đã mượn đủ số cuốn cho phép',
  no_rule: 'Chưa có luật mượn cho trường hợp này. Hãy nhờ quản lý thêm luật.',
  not_loanable: 'Cuốn này không cho mượn về (chỉ đọc tại chỗ, đang sửa, mất hoặc đã thanh lý)',
  already_on_loan: 'Cuốn này đang có người khác mượn. Hãy nhận trả trước.',
  held_for_other: 'Cuốn này đang được giữ cho người đặt trước khác',
  wrong_library: 'Cuốn này thuộc cơ sở bạn không phụ trách',
  unknown_barcode: 'Không có mã vạch này trong hệ thống',
  no_renewals_left: 'Đã hết số lần gia hạn',
  overdue: 'Sách đã quá hạn, không gia hạn được. Hãy trả sách và nộp phạt.',
  on_hold: 'Có người đang chờ đặt trước tài liệu này, không gia hạn được',
  available: 'Cơ sở này còn bản trên kệ, hãy đến mượn trực tiếp',
  already_borrowed: 'Bạn đọc đang mượn tài liệu này',
  already_held: 'Bạn đọc đã đặt trước tài liệu này',
  hold_limit: 'Đã đặt trước đủ số tài liệu cho phép',
  no_copies: 'Cơ sở này không có bản in cho mượn của tài liệu này',
  over_balance: 'Số tiền lớn hơn số nợ',
  receipt_used: 'Số biên lai này đã dùng cho khoản thu khác',
  not_open: 'Lượt mượn hoặc đặt trước này đã đóng',
  not_blocked: 'Lượt mượn này không bị chặn, hãy quét lại để cho mượn',
  self_approval: 'Không tự duyệt yêu cầu của chính mình, hãy nhờ quản lý khác',
  card_blocked: 'Thẻ đang bị chặn, hãy gặp thủ thư ở quầy',
};

export const refuse = (code: Refusal, status = 409, message = MESSAGES[code]) => new HttpException({ code, message }, status);

/** Cờ tính năng của mượn liên cơ sở (docs/dac-ta/circulation-nang-cao.md, mục 8). */
export const INTERBRANCH = 'interbranch_loans';
const IN_TRANSIT = 'Cuốn này đang được chuyển giữa hai cơ sở';

/** Lượt đặt trước còn mở, đủ để trả lại cuốn đã gán cho nó. */
interface Held { id: string; itemId: string | null; state: string; libraryId: string }
/** Điều chuyển còn mở của một cuốn. `personId`: người đang chờ cuốn đó, nếu lượt đặt còn chờ. */
interface Moving {
  id: string; state: 'requested' | 'in_transit'; fromLibrary: string; toLibrary: string; holdId: string | null; personId: string | null;
  to: Record<string, string>;
}
/** Số phận của một cuốn vừa rảnh: giữ luôn tại chỗ (`hold`), phải gửi đi (`sendTo`), hoặc lên kệ (cả hai null). */
export interface Next {
  readonly hold: { fullName: string; code: string | null; libraryId: string; pickupUntil: string } | null;
  readonly sendTo: { libraryId: string; library: Record<string, string>; fullName: string | null } | null;
}
const SHELVED: Next = { hold: null, sendTo: null };
const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

interface Person { id: string; fullName: string; externalId: string | null; email: string | null; status: string }
interface Item {
  id: string; instanceId: string; libraryId: string; barcode: string; loanType: string; condition: string; title: string;
}
interface Loan {
  id: string; itemId: string; personId: string; libraryId: string; dueAt: string; renewals: number; rule: Rule; overdue: boolean;
}
export interface Decision {
  readonly ok: boolean;
  readonly code: Refusal | null;
  readonly message: string | null;
  readonly rule: Rule | null;
  readonly dueAt: string | null;
  /** Cơ sở của lượt mượn: thường là cơ sở chủ của cuốn sách, khác đi nếu cuốn được chuyển tới theo đặt trước. */
  readonly libraryId?: string;
}

const MAX_AMOUNT = 100_000_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Vai trò quầy có thể chỉ ở một cơ sở. Quản lý mượn trả làm được ở mọi cơ sở. */
export const isManager = ({ roles }: Principal) => roles.some(({ role }) => role === 'circulation_manager');
export const deskAt = (user: Principal, libraryId: string) =>
  isManager(user) || user.roles.some(({ role, libraryId: at }) => role === 'circulation_desk' && (at === null || at === libraryId));

/** Người hay máy đang thao tác, đã quy về đúng những gì mượn trả cần biết. */
export interface Hand {
  /** null: máy. */
  readonly personId: string | null;
  /** Để ghi nhật ký và đánh dấu khoá idempotency. */
  readonly client: string;
  /** Có việc ở quầy nào không (nhận trả được sách của mọi cơ sở). */
  readonly desk: boolean;
  /** Được cho mượn, gia hạn sách của cơ sở này. */
  covers(libraryId: string): boolean;
}

export function handOf(actor: CirculationActor): Hand {
  if (actor.kind === 'machine') {
    return { personId: null, client: `machine:${actor.clientId}`, desk: true, covers: (libraryId) => libraryId === actor.libraryId };
  }
  const { user } = actor;
  const personId = actorOf(user);
  return {
    personId, client: `staff:${personId}`, covers: (libraryId) => deskAt(user, libraryId),
    desk: isManager(user) || user.roles.some(({ role }) => role === 'circulation_desk'),
  };
}
export const staff = (user: Principal) => handOf({ kind: 'staff', user });

/** Nhật ký: máy ghi là 'client' kèm mã máy, không mạo là người hay hệ thống. */
const record = (tx: Tx, hand: Hand, action: string, resource: string, detail: object) =>
  hand.personId !== null
    ? audit(tx, hand.personId, action, resource, detail)
    : tx.query(sql`
        INSERT INTO platform.audit_log (actor_kind, action, resource, ip, detail)
        VALUES ('client', ${action}, ${resource}, ${requestIp()}, ${JSON.stringify({ ...detail, client: hand.client })})`);

const note = (tx: Tx, actor: string | Hand, action: string, resource: string, detail: object) =>
  typeof actor === 'string' ? audit(tx, actor, action, resource, detail) : record(tx, actor, action, resource, detail);

@Injectable()
export class Desk {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(DeskCatalog) private readonly catalog: DeskCatalog,
    @Inject(Features) private readonly features: Features,
  ) {}

  // ------------------------------------------------------------------ đọc
  libraries(user: Principal) {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`
        SELECT id, code, name FROM iam.library ORDER BY code`);
      return rows.map((row) => ({ ...row, desk: deskAt(user, row.id) }));
    });
  }

  findPatrons(q: string) {
    const text = q.normalize('NFC').trim();
    if (text.length < 2) return Promise.resolve([]);
    return this.db.transaction((tx) => tx.query(sql`
      SELECT id, full_name AS "fullName", external_id AS code, email, status FROM iam.person
       WHERE status <> 'erased' AND (external_id = ${text} OR email = ${text.toLowerCase()}
          OR public.unaccent(lower(full_name)) LIKE '%' || public.unaccent(lower(${text})) || '%')
       ORDER BY external_id = ${text} DESC, full_name LIMIT 20`));
  }

  patron(personId: string) {
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      const affiliations = await this.affiliations(tx, personId);
      const rules = await this.rules(tx);
      const loans = await this.openLoans(tx, personId);
      const balance = await this.balance(tx, personId);
      const cardBlock = await this.cardBlockOf(tx, personId);
      const blocks = this.blocks(person, affiliations, loans, balance, rules, cardBlock !== null);
      return {
        person: { id: person.id, fullName: person.fullName, code: person.externalId, email: person.email, status: person.status },
        affiliations,
        balance,
        blocks: blocks.map((code) => ({ code, message: MESSAGES[code] })),
        cardBlock,
        loans: await Promise.all(loans.map(async (loan) => ({ ...(await this.loanView(tx, loan)) }))),
        holds: await this.holdsOf(tx, personId),
        ledger: await this.ledger(tx, personId),
        clearance: { clear: loans.length === 0 && balance === 0, openLoans: loans.length, balance },
      };
    });
  }

  clearance(personId: string) {
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      const [{ n }] = (await tx.query<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM circulation.loan WHERE person_id = ${personId} AND returned_at IS NULL`)) as [{ n: number }];
      const balance = await this.balance(tx, personId);
      const [{ at }] = (await tx.query<{ at: string }>(sql`SELECT now() AS at`)) as [{ at: string }];
      return { person: { fullName: person.fullName, code: person.externalId }, clear: n === 0 && balance === 0, openLoans: n, balance, checkedAt: at };
    });
  }

  readyHolds(libraryId: string) {
    return this.db.transaction((tx) => tx.query(sql`
      SELECT h.id, h.pickup_until AS "pickupUntil", p.full_name AS "fullName", p.external_id AS code,
             i.barcode, repository.shown_title(c.tenant_id, c.id, c.title) AS title, h.pickup_until < now() AS expired
        FROM circulation.hold h
        JOIN iam.person p ON (p.tenant_id, p.id) = (h.tenant_id, h.person_id)
        JOIN catalog.item i ON (i.tenant_id, i.id) = (h.tenant_id, h.item_id)
        JOIN catalog.instance c ON (c.tenant_id, c.id) = (h.tenant_id, h.instance_id)
       WHERE h.state = 'ready' AND h.pickup_library = ${libraryId} ORDER BY h.pickup_until, h.id`));
  }

  /** Tìm tài liệu để đặt trước hộ: theo nhan đề (không dấu cũng được) hoặc mã vạch một bản bất kỳ. */
  findInstances(q: string) {
    const text = q.normalize('NFC').trim();
    if (text.length < 2) return Promise.resolve([]);
    const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    return this.db.transaction(async (tx) => {
      const found = await tx.query<{ id: string; title: string; year: number | null }>(sql`
        SELECT c.id, c.title, c.published_year AS year FROM catalog.instance c
         WHERE c.id NOT IN (SELECT repository.hidden_instances())
           AND EXISTS (SELECT FROM catalog.item i WHERE i.instance_id = c.id AND i.condition = 'normal' AND i.loan_type <> 'reference')
           AND (public.unaccent(lower(c.title)) LIKE public.unaccent(lower(${pattern}))
                OR EXISTS (SELECT FROM catalog.item i WHERE i.instance_id = c.id AND i.barcode = ${text}))
         ORDER BY c.title, c.id LIMIT 10`);
      const out = [];
      for (const row of found) out.push({ ...row, libraries: await this.holdOptions(row.id) });
      return out;
    });
  }

  // ------------------------------------------------------------------ mượn
  /** Công cụ "thử": người này mượn cuốn này hôm nay thì ra sao. Không ghi gì. */
  tryCheckout(personId: string, barcode: string, actor: CirculationActor): Promise<Decision> {
    const hand = handOf(actor);
    return this.db.transaction(async (tx) => {
      const item = await this.item(tx, barcode);
      if (!item) return decided('unknown_barcode');
      return this.decide(tx, await this.person(tx, personId), item, hand);
    });
  }

  /** Mã cơ sở (như `LIB-01`) sang mã nội bộ; không có thì 422. */
  libraryIdByCode(code: unknown): Promise<string> {
    return this.db.transaction(async (tx) => {
      const [found] = typeof code === 'string' ? await tx.query<{ id: string }>(sql`SELECT id FROM iam.library WHERE code = ${code}`) : [];
      if (!found) throw invalid({ library: 'Không có cơ sở nhận sách với mã này' });
      return found.id;
    });
  }

  /** Mã nội bộ của bạn đọc, từ mã nội bộ hoặc mã trên thẻ. */
  personId(patron: PatronRef): Promise<string> {
    if ('id' in patron) return Promise.resolve(patron.id);
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE external_id = ${patron.code}`);
      if (!found) throw new NotFoundException('Không có bạn đọc này');
      return found.id;
    });
  }

  checkout(personId: string, barcode: string, actor: CirculationActor, key?: string) {
    const hand = handOf(actor);
    return this.db.transaction((tx) => once(tx, hand.client, key, ['checkout', personId, barcode], async () => {
      const person = await this.person(tx, personId);
      const item = await this.item(tx, barcode);
      if (!item) throw refuse('unknown_barcode', 404);
      return this.lend(tx, person, item, hand);
    })).catch(translate);
  }

  /** Biên mục khi mượn: mã vạch chưa có trong hệ thống. Tạo biểu ghi nháp, bản in, rồi cho mượn, cùng một giao dịch. */
  quickCheckout(body: Record<string, unknown>, user: Principal) {
    const hand = staff(user);
    const actor = actorOf(user);
    const personId = uuid(body.personId, 'personId');
    const libraryId = uuid(body.libraryId, 'libraryId');
    const errors: Record<string, string> = {};
    const title = text(body.title, 1000);
    const author = text(body.author, 300) || null;
    const barcode = typeof body.barcode === 'string' ? body.barcode.trim() : '';
    const year = body.year === undefined || body.year === null || body.year === '' ? null : Number(body.year);
    if (!title) errors.title = 'Hãy nhập nhan đề';
    if (!/^[^\s\p{C}]{1,64}$/u.test(barcode)) errors.barcode = 'Mã vạch không được trống hay có dấu cách, tối đa 64 ký tự';
    if (year !== null && !(Number.isInteger(year) && year >= 1000 && year <= 2200)) errors.year = 'Năm không hợp lệ';
    if (Object.keys(errors).length) throw invalid(errors);
    if (!deskAt(user, libraryId)) throw refuse('wrong_library', 403);
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      const [library] = await tx.query(sql`SELECT 1 FROM iam.library WHERE id = ${libraryId}`);
      if (!library) throw invalid({ libraryId: 'Không có cơ sở này' });
      // Kiểm bạn đọc trước khi tạo biểu ghi: bị chặn thì không để lại biểu ghi thừa.
      const preview = await this.decide(tx, person, {
        id: '00000000-0000-0000-0000-000000000000', instanceId: '', libraryId, barcode, loanType: 'standard', condition: 'normal', title,
      }, hand);
      if (!preview.ok) throw refuse(preview.code!);
      const made = await this.catalog.quickItem(tx, { title, author, year, barcode, libraryId }, actor);
      if (!made) throw new ConflictException({ code: 'barcode_taken', message: 'Mã vạch vừa được dùng cho bản khác. Hãy quét lại.' });
      const item = await this.item(tx, barcode);
      return { ...(await this.lend(tx, person, item!, hand)), quick: true };
    }).catch(translate);
  }

  private async lend(tx: Tx, person: Person, item: Item, hand: Hand) {
    await lockPerson(tx, person.id);
    const [open] = await tx.query<{ id: string; personId: string }>(sql`
      SELECT id, person_id AS "personId" FROM circulation.loan WHERE item_id = ${item.id} AND returned_at IS NULL`);
    if (open?.personId === person.id) {
      // Quét lại cuốn đang mượn: trả về lượt cũ, không tạo lượt mới.
      return { already: true, loan: await this.loanView(tx, (await this.loan(tx, open.id))!) };
    }
    let decision = await this.decide(tx, person, item, hand);
    // Bị chặn vì tình trạng của bạn đọc mà đã được duyệt ghi đè: xét lại, bỏ qua đúng những chặn đã duyệt. Chỉ ở quầy.
    let override: string | null = null;
    if (!decision.ok && hand.personId !== null && OVERRIDABLE.has(decision.code!)) {
      const approved = await permit(tx, person.id, item.id);
      if (approved) {
        decision = await this.decide(tx, person, item, hand, approved.blocks);
        override = approved.id;
      }
    }
    if (!decision.ok) throw refuse(decision.code!, decision.code === 'wrong_library' ? 403 : 409, decision.message!);
    const rule = decision.rule!;
    // Đã qua decide thì điều chuyển còn chờ gửi của cuốn này (nếu có) là cho chính người này: họ mượn luôn, thôi gửi.
    await tx.query(sql`UPDATE circulation.transfer SET state = 'cancelled' WHERE item_id = ${item.id} AND state = 'requested'`);
    const [loan] = (await tx.query<{ id: string }>(sql`
      INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot)
      VALUES (${item.id}, ${person.id}, ${decision.libraryId}, ${decision.dueAt}, ${JSON.stringify(rule)}) RETURNING id`)) as [{ id: string }];
    // Mượn được một bản của tài liệu đã đặt trước thì việc đặt trước xong. Cuốn khác đang dành cho người này thì nhường lại.
    const held = await tx.query<Held>(sql`
      SELECT id, item_id AS "itemId", state, pickup_library AS "libraryId" FROM circulation.hold
       WHERE person_id = ${person.id} AND instance_id = ${item.instanceId} AND state IN ('waiting','ready') FOR UPDATE`);
    await tx.query(sql`UPDATE circulation.hold SET state = 'fulfilled' WHERE id = ANY (${held.map(({ id }) => id)}::uuid[])`);
    for (const hold of held) if (hold.itemId !== item.id) await this.release(tx, hold);
    if (override) await use(tx, override, loan.id);
    await emit(tx, 'vn.edu.unilib.loan.created.v1', `loans/${loan.id}`, { ...who(person), dueAt: decision.dueAt! });
    await record(tx, hand, 'circulation.loan.create', `loan:${loan.id}`, override ? { override } : {});
    return { already: false, loan: await this.loanView(tx, (await this.loan(tx, loan.id))!) };
  }

  /**
   * Cho yêu cầu ghi đè: mọi chặn đang ngăn bạn đọc mượn cuốn này. Vướng điều gì không ghi đè được thì từ chối luôn.
   */
  async blocksOf(tx: Tx, personId: string, barcode: string, hand: Hand): Promise<{ itemId: string; blocks: Refusal[] }> {
    const person = await this.person(tx, personId);
    const item = await this.item(tx, barcode);
    if (!item) throw refuse('unknown_barcode', 404);
    const waived = new Set<Refusal>();
    let decision = await this.decide(tx, person, item, hand, waived);
    while (!decision.ok && OVERRIDABLE.has(decision.code!)) {
      waived.add(decision.code!);
      decision = await this.decide(tx, person, item, hand, waived);
    }
    if (!decision.ok) throw refuse(decision.code!, decision.code === 'wrong_library' ? 403 : 409, decision.message!);
    if (!waived.size) throw refuse('not_blocked');
    return { itemId: item.id, blocks: [...waived] };
  }

  private async decide(tx: Tx, person: Person, item: Item, hand: Hand, waived: ReadonlySet<Refusal> = new Set()): Promise<Decision> {
    const moving = await this.moving(tx, item.id);
    if (moving && !(moving.state === 'requested' && moving.personId === person.id)) return decided('not_loanable', null, IN_TRANSIT);
    // Cuốn đã chuyển tới cơ sở nhận cho người này thì quầy ở đó cho mượn, theo luật và lịch của cơ sở đó.
    const [ready] = await tx.query<{ libraryId: string }>(sql`
      SELECT pickup_library AS "libraryId" FROM circulation.hold WHERE item_id = ${item.id} AND person_id = ${person.id} AND state = 'ready'`);
    const libraryId = ready?.libraryId ?? item.libraryId;
    if (!hand.covers(libraryId)) return decided('wrong_library');
    if (item.condition !== 'normal') return decided('not_loanable');
    const affiliations = await this.affiliations(tx, person.id);
    const rules = await this.rules(tx);
    const loans = await this.openLoans(tx, person.id);
    const balance = await this.balance(tx, person.id);
    const block = this.blocks(person, affiliations, loans, balance, rules, (await this.cardBlockOf(tx, person.id)) !== null).find((code) => !waived.has(code));
    if (block) return decided(block);
    const rule = pickRule(rules, { libraryId, affiliations, loanType: item.loanType });
    if (!rule) return decided('no_rule');
    if (rule.maxLoans === 0 || rule.loanDays === 0) return decided('not_loanable', rule);
    if (!waived.has('limit_reached') && loans.filter((loan) => loan.itemId !== item.id).length >= rule.maxLoans) return decided('limit_reached', rule);
    const [open] = await tx.query<{ personId: string }>(sql`
      SELECT person_id AS "personId" FROM circulation.loan WHERE item_id = ${item.id} AND returned_at IS NULL`);
    if (open && open.personId !== person.id) return decided('already_on_loan', rule);
    const [held] = await tx.query(sql`
      SELECT 1 FROM circulation.hold WHERE item_id = ${item.id} AND state = 'ready' AND person_id <> ${person.id}`);
    if (held) return decided('held_for_other', rule);
    return { ok: true, code: null, message: null, rule, libraryId, dueAt: await dueAt(tx, libraryId, rule.loanDays) };
  }

  /** Các lý do chặn chung của bạn đọc. Mức nợ cho phép lấy theo luật của sách thường ở mọi cơ sở. */
  private blocks(person: Person, affiliations: string[], loans: Loan[], balance: number, rules: Rule[], cardBlocked = false): Refusal[] {
    const out: Refusal[] = [];
    if (cardBlocked) out.push('card_blocked');
    if (person.status !== 'active') out.push('patron_inactive');
    if (!affiliations.length) out.push('no_affiliation');
    const general = rules.filter((rule) => rule.libraryId === null);
    const limit = pickRule(general.length ? general : rules, { libraryId: '', affiliations, loanType: 'standard' })?.maxDebt ?? 0;
    if (balance > limit) out.push('has_debt');
    if (loans.some((loan) => loan.overdue)) out.push('has_overdue');
    return out;
  }

  // ------------------------------------------------------------------ chặn thẻ
  /** Dòng chặn thẻ chưa gỡ của bạn đọc, null nếu không bị chặn. */
  private async cardBlockOf(tx: Tx, personId: string) {
    const [row] = await tx.query<{ id: string; reason: string; retained: boolean; at: string; library: string | null; byMachine: boolean }>(sql`
      SELECT b.id, b.reason, b.card_retained AS retained, b.created_at AS at, l.code AS library, b.client_id IS NOT NULL AS "byMachine"
        FROM circulation.card_block b LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (b.tenant_id, b.library_id)
       WHERE b.person_id = ${personId} AND b.released_at IS NULL`);
    return row ?? null;
  }

  /**
   * Chặn thẻ do trạm báo (SIP2 lệnh 01) hoặc thủ thư. Báo lần hai khi đang chặn là lặp lại, không thêm dòng. Chặn mượn, gia hạn,
   * đặt trước; chỉ thủ thư gỡ được (`releaseCard`).
   */
  blockCard(personId: string, actor: CirculationActor, input: { reason: string; retained: boolean }) {
    const hand = handOf(actor);
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      await lockPerson(tx, person.id);
      const machine = actor.kind === 'machine';
      const [fresh] = await tx.query<{ id: string }>(sql`
        INSERT INTO circulation.card_block (person_id, library_id, client_id, card_retained, reason)
        VALUES (${person.id}, ${machine ? actor.libraryId : null}, ${machine ? await this.machineId(tx, actor.clientId) : null}, ${input.retained}, ${input.reason})
        ON CONFLICT (tenant_id, person_id) WHERE released_at IS NULL DO NOTHING RETURNING id`);
      if (fresh) await record(tx, hand, 'circulation.card.block', `person:${person.id}`, { reason: input.reason, retained: input.retained });
      return { already: !fresh };
    });
  }

  /** Thủ thư gỡ chặn ở quầy, bắt buộc ghi lý do. */
  releaseCard(personId: string, reasonRaw: unknown, user: Principal) {
    const reason = typeof reasonRaw === 'string' ? reasonRaw.normalize('NFC').trim() : '';
    if (!reason || reason.length > 255 || /\p{C}/u.test(reason)) throw invalid({ reason: 'Hãy ghi lý do gỡ chặn (tối đa 255 ký tự)' });
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      await lockPerson(tx, person.id);
      const [done] = await tx.query<{ id: string }>(sql`
        UPDATE circulation.card_block SET released_at = now(), released_by = ${actor}, release_reason = ${reason}
         WHERE person_id = ${person.id} AND released_at IS NULL RETURNING id`);
      if (!done) throw refuse('not_blocked', 409, 'Thẻ này không bị chặn');
      await audit(tx, actor, 'circulation.card.release', `person:${person.id}`, { reason });
      return { released: true };
    });
  }

  private async machineId(tx: Tx, clientId: string): Promise<string | null> {
    const [row] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.machine_client WHERE client_id = ${clientId}`);
    return row?.id ?? null;
  }

  // ------------------------------------------------------------------ trả
  checkin(barcode: string, actor: CirculationActor, key?: string) {
    const hand = handOf(actor);
    if (!hand.desk) throw refuse('wrong_library', 403);
    return this.db.transaction((tx) => once(tx, hand.client, key, ['checkin', barcode], async () => {
      const item = await this.item(tx, barcode);
      if (!item) throw refuse('unknown_barcode', 404);
      const [open] = await tx.query<{ id: string }>(sql`
        SELECT id FROM circulation.loan WHERE item_id = ${item.id} AND returned_at IS NULL FOR UPDATE`);
      if (!open) {
        const moving = await this.moving(tx, item.id);
        const message = !moving ? 'Cuốn này không có ai mượn'
          : moving.state === 'requested' ? `Cuốn này đang chờ gửi sang ${nameOf(moving.to)}. Gửi đi rồi bấm “Đã gửi” ở màn hình Điều chuyển.`
            : `Cuốn này đang trên đường tới ${nameOf(moving.to)}. Bấm “Đã nhận” ở màn hình Điều chuyển.`;
        return { returned: false as const, barcode, title: item.title, message };
      }
      const loan = (await this.loan(tx, open.id))!;
      const fine = await this.close(tx, loan, 'returned');
      const person = await this.person(tx, loan.personId);
      const next = await this.offerNext(tx, item.id, loan.libraryId);
      await emit(tx, 'vn.edu.unilib.loan.returned.v1', `loans/${loan.id}`, who(person));
      await record(tx, hand, 'circulation.loan.return', `loan:${loan.id}`, {});
      return {
        returned: true as const, barcode, title: item.title, borrower: person.fullName,
        daysLate: fine.daysLate, fine: fine.amount, hold: next.hold, sendTo: next.sendTo,
      };
    }));
  }

  /** Đóng lượt mượn và ghi phạt quá hạn (nếu có), một lần duy nhất cho mỗi lượt. */
  private async close(tx: Tx, loan: Loan, outcome: 'returned' | 'lost') {
    await tx.query(sql`
      UPDATE circulation.loan SET returned_at = greatest(now(), checked_out_at), outcome = ${outcome} WHERE id = ${loan.id}`);
    const daysLate = await lateDays(tx, loan.id);
    const amount = fineFor(daysLate, loan.rule);
    if (amount > 0) {
      const [row] = await tx.query(sql`
        INSERT INTO circulation.ledger (person_id, loan_id, kind, amount) VALUES (${loan.personId}, ${loan.id}, 'fine', ${amount})
        ON CONFLICT (tenant_id, loan_id) WHERE kind = 'fine' DO NOTHING RETURNING 1`);
      if (row) await emit(tx, 'vn.edu.unilib.fee.assessed.v1', `loans/${loan.id}`, { ...who(await this.person(tx, loan.personId)), kind: 'fine', amount });
    }
    return { daysLate, amount };
  }

  // ------------------------------------------------------------------ gia hạn, mất
  /** `hand` null: bạn đọc tự gia hạn lượt của chính mình (`ownerId`). */
  renew(loanId: string, hand: Hand | null, ownerId: string | null, key?: string) {
    const client = hand?.client ?? `self:${ownerId}`;
    return this.db.transaction((tx) => once(tx, client, key, ['renew', loanId], () => this.extend(tx, loanId, hand, ownerId)));
  }

  /** Gia hạn theo mã vạch: trạm tự mượn chỉ biết thẻ và cuốn sách. */
  renewByBarcode(personId: string, barcode: string, actor: CirculationActor, key: string) {
    const hand = handOf(actor);
    return this.db.transaction((tx) => once(tx, hand.client, key, ['renew', personId, barcode], async () => {
      const item = await this.item(tx, barcode);
      if (!item) throw refuse('unknown_barcode', 404);
      const [open] = await tx.query<{ id: string }>(sql`
        SELECT id FROM circulation.loan WHERE item_id = ${item.id} AND person_id = ${personId} AND returned_at IS NULL`);
      if (!open) throw refuse('not_open');
      return this.extend(tx, open.id, hand, null);
    }));
  }

  private async extend(tx: Tx, loanId: string, hand: Hand | null, ownerId: string | null) {
    await tx.query(sql`SELECT 1 FROM circulation.loan WHERE id = ${loanId} FOR UPDATE`);
    const loan = await this.loan(tx, loanId);
    if (!loan || (ownerId !== null && loan.personId !== ownerId)) throw new NotFoundException();
    if (hand && !hand.covers(loan.libraryId)) throw refuse('wrong_library', 403);
    const why = await this.whyNotRenew(tx, loan);
    if (why) throw refuse(why);
    const due = await dueAt(tx, loan.libraryId, loan.rule.loanDays);
    await tx.query(sql`UPDATE circulation.loan SET due_at = ${due}, renewals = renewals + 1 WHERE id = ${loanId}`);
    await emit(tx, 'vn.edu.unilib.loan.renewed.v1', `loans/${loanId}`, { ...who(await this.person(tx, loan.personId)), dueAt: due });
    if (hand) await record(tx, hand, 'circulation.loan.renew', `loan:${loanId}`, {});
    else await audit(tx, ownerId, 'circulation.loan.renew', `loan:${loanId}`, {});
    return this.loanView(tx, (await this.loan(tx, loanId))!);
  }

  private async whyNotRenew(tx: Tx, loan: Loan): Promise<Refusal | null> {
    const person = await this.person(tx, loan.personId);
    if (person.status !== 'active') return 'patron_inactive';
    if (await this.cardBlockOf(tx, loan.personId)) return 'card_blocked';
    if (loan.overdue) return 'overdue';
    if (loan.renewals >= loan.rule.maxRenewals) return 'no_renewals_left';
    if ((await this.balance(tx, loan.personId)) > loan.rule.maxDebt) return 'has_debt';
    const [waiting] = await tx.query(sql`
      SELECT 1 FROM circulation.hold h JOIN catalog.item i ON (i.tenant_id, i.instance_id) = (h.tenant_id, h.instance_id)
       WHERE i.id = ${loan.itemId} AND h.state = 'waiting'`);
    return waiting ? 'on_hold' : null;
  }

  lost(loanId: string, body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const amount = money(body.amount, 'amount', true);
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT 1 FROM circulation.loan WHERE id = ${loanId} FOR UPDATE`);
      const loan = await this.loan(tx, loanId);
      if (!loan) throw new NotFoundException();
      if (!deskAt(user, loan.libraryId)) throw refuse('wrong_library', 403);
      const fine = await this.close(tx, loan, 'lost');
      if (amount > 0) {
        await tx.query(sql`
          INSERT INTO circulation.ledger (person_id, loan_id, kind, amount, created_by) VALUES (${loan.personId}, ${loan.id}, 'lost_fee', ${amount}, ${actor})`);
        await emit(tx, 'vn.edu.unilib.fee.assessed.v1', `loans/${loan.id}`, { ...who(await this.person(tx, loan.personId)), kind: 'lost_fee', amount });
      }
      await this.catalog.markLost(tx, loan.itemId, actor);
      await audit(tx, actor, 'circulation.loan.lost', `loan:${loan.id}`, { amount });
      return { fine: fine.amount, lostFee: amount, balance: await this.balance(tx, loan.personId) };
    });
  }

  // ------------------------------------------------------------------ đặt trước
  /** Bật liên cơ sở thì cơ sở không có bản nào cũng nhận đặt được, miễn trường còn bản cho mượn. */
  async holdOptions(instanceId: string) {
    const anywhere = await this.features.isOn(INTERBRANCH);
    const rows = await this.db.transaction(async (tx) => tx.query<{ id: string; name: Record<string, string>; copies: number; available: number }>(sql`
      SELECT l.id, l.name, count(i.id)::int AS copies,
             count(i.id) FILTER (WHERE NOT EXISTS (SELECT FROM circulation.loan o WHERE (o.tenant_id, o.item_id) = (i.tenant_id, i.id) AND o.returned_at IS NULL)
                                AND NOT EXISTS (SELECT FROM circulation.hold h WHERE (h.tenant_id, h.item_id) = (i.tenant_id, i.id) AND h.state = 'ready')
                                AND NOT EXISTS (SELECT FROM circulation.transfer t WHERE (t.tenant_id, t.item_id) = (i.tenant_id, i.id) AND t.state IN ('requested','in_transit')))::int AS available
        FROM iam.library l
        LEFT JOIN catalog.item i ON (i.tenant_id, i.library_id) = (l.tenant_id, l.id)
             AND i.instance_id = ${instanceId} AND i.condition = 'normal' AND i.loan_type <> 'reference'
       GROUP BY l.id, l.name, l.code
      HAVING count(i.id) > 0 OR (${anywhere}::boolean AND EXISTS (SELECT FROM catalog.item x
             WHERE x.instance_id = ${instanceId} AND x.condition = 'normal' AND x.loan_type <> 'reference'))
       ORDER BY l.code`));
    // `transfer`: đặt ở cơ sở này thì có cuốn đang trên kệ nơi khác được chuyển tới ngay.
    const spare = (id: string) => anywhere && rows.some((other) => other.id !== id && other.available > 0);
    return rows.map((row) => ({ ...row, ...(row.available === 0 && spare(row.id) && { transfer: true }) }));
  }

  /** `actor`: mã người (quầy, bạn đọc) hoặc `Hand` của máy ngoài, để nhật ký ghi đúng là máy. */
  placeHold(personId: string, instanceId: string, libraryId: string, actor: string | Hand, publicOnly: boolean) {
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      if (person.status !== 'active') throw refuse('patron_inactive');
      if (await this.cardBlockOf(tx, personId)) throw refuse('card_blocked');
      const [instance] = await tx.query<{ visibility: string }>(sql`SELECT visibility FROM catalog.instance WHERE id = ${instanceId}`);
      if (!instance || (publicOnly && instance.visibility !== 'public')) throw new NotFoundException();
      await lockPerson(tx, personId);
      const option = (await this.holdOptions(instanceId)).find(({ id }) => id === libraryId);
      if (!option) throw refuse('no_copies');
      if (option.available > 0) throw refuse('available');
      const [mine] = await tx.query(sql`
        SELECT 1 FROM circulation.loan o JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id)
         WHERE o.person_id = ${personId} AND o.returned_at IS NULL AND i.instance_id = ${instanceId}`);
      if (mine) throw refuse('already_borrowed');
      const affiliations = await this.affiliations(tx, personId);
      if (!affiliations.length) throw refuse('no_affiliation');
      const rule = pickRule(await this.rules(tx), { libraryId, affiliations, loanType: 'standard' });
      if (!rule) throw refuse('no_rule');
      const [{ n }] = (await tx.query<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM circulation.hold WHERE person_id = ${personId} AND state IN ('waiting','ready')`)) as [{ n: number }];
      if (n >= rule.maxHolds) throw refuse('hold_limit');
      const [hold] = await tx.query<{ id: string }>(sql`
        INSERT INTO circulation.hold (instance_id, person_id, pickup_library) VALUES (${instanceId}, ${personId}, ${libraryId})
        ON CONFLICT (tenant_id, instance_id, person_id) WHERE state IN ('waiting','ready') DO NOTHING RETURNING id`);
      if (!hold) throw refuse('already_held');
      if (await this.features.isOn(INTERBRANCH)) await this.summon(tx, hold.id, instanceId, libraryId);
      await note(tx, actor, 'circulation.hold.place', `hold:${hold.id}`, {});
      return (await this.holdsOf(tx, personId)).find(({ id }) => id === hold.id);
    }).catch(translate);
  }

  /** `precondition`: chạy sau khi khoá dòng, để so `If-Match` với đúng trạng thái đang có. */
  cancelHold(holdId: string, actor: string | Hand, ownerId: string | null, user: Principal | null, precondition?: (hold: { state: string }) => void) {
    return this.db.transaction(async (tx) => {
      const [hold] = await tx.query<{ personId: string; itemId: string | null; state: string; libraryId: string }>(sql`
        SELECT person_id AS "personId", item_id AS "itemId", state, pickup_library AS "libraryId"
          FROM circulation.hold WHERE id = ${holdId} FOR UPDATE`);
      if (!hold || (ownerId !== null && hold.personId !== ownerId)) throw new NotFoundException();
      if (user && !deskAt(user, hold.libraryId)) throw refuse('wrong_library', 403);
      precondition?.(hold);
      if (hold.state !== 'waiting' && hold.state !== 'ready') throw refuse('not_open');
      await tx.query(sql`UPDATE circulation.hold SET state = 'cancelled' WHERE id = ${holdId}`);
      await this.release(tx, { ...hold, id: holdId });
      await note(tx, actor, 'circulation.hold.cancel', `hold:${holdId}`, {});
      return { cancelled: true };
    });
  }

  /**
   * Cuốn vừa rảnh ở cơ sở `at`: người chờ nhận tại đó được giữ ngay; liên cơ sở thì tới người chờ ở nơi khác; không còn ai
   * và cuốn đang ở cơ sở khác thì gửi về cơ sở chủ.
   */
  async offerNext(tx: Tx, itemId: string, at: string): Promise<Next> {
    const [item] = await tx.query<{ instanceId: string; home: string; lendable: boolean; reference: boolean; busy: boolean }>(sql`
      SELECT i.instance_id AS "instanceId", i.library_id AS home, i.condition = 'normal' AS lendable, i.loan_type = 'reference' AS reference,
             EXISTS (SELECT FROM circulation.loan o WHERE (o.tenant_id, o.item_id) = (i.tenant_id, i.id) AND o.returned_at IS NULL)
             OR EXISTS (SELECT FROM circulation.hold r WHERE (r.tenant_id, r.item_id) = (i.tenant_id, i.id) AND r.state = 'ready')
             OR EXISTS (SELECT FROM circulation.transfer t WHERE (t.tenant_id, t.item_id) = (i.tenant_id, i.id) AND t.state IN ('requested','in_transit')) AS busy
        FROM catalog.item i WHERE i.id = ${itemId} FOR UPDATE OF i`);
    if (!item || item.busy) return SHELVED;
    if (item.lendable) {
      const elsewhere = !item.reference && (await this.features.isOn(INTERBRANCH));
      const [next] = await tx.query<{ id: string; personId: string; libraryId: string }>(sql`
        SELECT h.id, h.person_id AS "personId", h.pickup_library AS "libraryId" FROM circulation.hold h
         WHERE h.instance_id = ${item.instanceId} AND h.state = 'waiting' AND (h.pickup_library = ${at} OR ${elsewhere}::boolean)
           AND NOT EXISTS (SELECT FROM circulation.transfer t WHERE (t.tenant_id, t.hold_id) = (h.tenant_id, h.id) AND t.state IN ('requested','in_transit'))
         ORDER BY h.pickup_library = ${at} DESC, h.placed_at, h.id LIMIT 1 FOR UPDATE OF h SKIP LOCKED`);
      if (next?.libraryId === at) return { hold: await this.ready(tx, next, itemId), sendTo: null };
      if (next) return { hold: null, sendTo: await this.send(tx, itemId, at, next.libraryId, next) };
    }
    return item.home === at ? SHELVED : { hold: null, sendTo: await this.send(tx, itemId, at, item.home, null) };
  }

  /** Cuốn điều chuyển đã tới nơi: giữ cho người đã đặt, hoặc (họ đã huỷ, hay đây là lượt trả về) tìm người kế tiếp. */
  async arrived(tx: Tx, itemId: string, at: string, holdId: string | null): Promise<Next> {
    const [hold] = await tx.query<{ id: string; personId: string; libraryId: string }>(sql`
      SELECT h.id, h.person_id AS "personId", h.pickup_library AS "libraryId" FROM circulation.hold h
        JOIN catalog.item i ON i.tenant_id = h.tenant_id AND i.id = ${itemId} AND i.condition = 'normal'
       WHERE h.id = ${holdId} AND h.state = 'waiting' FOR UPDATE OF h`);
    return hold ? { hold: await this.ready(tx, hold, itemId), sendTo: null } : this.offerNext(tx, itemId, at);
  }

  private async ready(tx: Tx, hold: { id: string; personId: string; libraryId: string }, itemId: string): Promise<NonNullable<Next['hold']>> {
    const affiliations = await this.affiliations(tx, hold.personId);
    const days = pickRule(await this.rules(tx), { libraryId: hold.libraryId, affiliations, loanType: 'standard' })?.holdPickupDays ?? 3;
    const until = await dueAt(tx, hold.libraryId, days);
    await tx.query(sql`UPDATE circulation.hold SET state = 'ready', item_id = ${itemId}, pickup_until = ${until} WHERE id = ${hold.id}`);
    const person = await this.person(tx, hold.personId);
    await emit(tx, 'vn.edu.unilib.hold.ready.v1', `holds/${hold.id}`, { ...who(person), pickupUntil: until });
    return { fullName: person.fullName, code: person.externalId, libraryId: hold.libraryId, pickupUntil: until };
  }

  /** Ghi yêu cầu điều chuyển. `hold` null: trả về cơ sở chủ. */
  private async send(tx: Tx, itemId: string, from: string, to: string, hold: { id: string; personId: string } | null): Promise<Next['sendTo']> {
    const [made] = await tx.query(sql`
      INSERT INTO circulation.transfer (item_id, from_library, to_library, hold_id) VALUES (${itemId}, ${from}, ${to}, ${hold?.id ?? null})
      ON CONFLICT DO NOTHING RETURNING id`);
    if (!made) return null;
    if (hold) await tx.query(sql`UPDATE circulation.hold SET item_id = ${itemId} WHERE id = ${hold.id}`);
    const [library] = (await tx.query<{ name: Record<string, string> }>(sql`SELECT name FROM iam.library WHERE id = ${to}`)) as [{ name: Record<string, string> }];
    return { libraryId: to, library: library.name, fullName: hold ? (await this.person(tx, hold.personId)).fullName : null };
  }

  /** Lượt đặt mới hay vừa mất cuốn đã gán: tìm một bản đang trên kệ ở cơ sở khác để chuyển tới. */
  async summon(tx: Tx, holdId: string, instanceId: string, pickup: string, except: string | null = null): Promise<void> {
    const [item] = await tx.query<{ id: string; libraryId: string }>(sql`
      SELECT i.id, i.library_id AS "libraryId" FROM catalog.item i
       WHERE i.instance_id = ${instanceId} AND i.condition = 'normal' AND i.loan_type <> 'reference' AND i.library_id <> ${pickup}
         AND i.id IS DISTINCT FROM ${except}::uuid
         AND NOT EXISTS (SELECT FROM circulation.loan o WHERE (o.tenant_id, o.item_id) = (i.tenant_id, i.id) AND o.returned_at IS NULL)
         AND NOT EXISTS (SELECT FROM circulation.hold h WHERE (h.tenant_id, h.item_id) = (i.tenant_id, i.id) AND h.state = 'ready')
         AND NOT EXISTS (SELECT FROM circulation.transfer t WHERE (t.tenant_id, t.item_id) = (i.tenant_id, i.id) AND t.state IN ('requested','in_transit'))
       ORDER BY i.barcode LIMIT 1 FOR UPDATE OF i SKIP LOCKED`);
    if (!item) return;
    const [hold] = (await tx.query<{ personId: string }>(sql`SELECT person_id AS "personId" FROM circulation.hold WHERE id = ${holdId}`)) as [{ personId: string }];
    await this.send(tx, item.id, item.libraryId, pickup, { id: holdId, personId: hold.personId });
  }

  /** Lượt đặt không còn cần cuốn đã gán: nhường cho người kế tiếp; điều chuyển chưa gửi thì thôi gửi, đã gửi thì để tới nơi. */
  private async release(tx: Tx, hold: Held): Promise<void> {
    if (!hold.itemId) return;
    if (hold.state === 'ready') {
      await this.offerNext(tx, hold.itemId, hold.libraryId);
      return;
    }
    const moving = await this.moving(tx, hold.itemId);
    if (moving?.state !== 'requested' || moving.holdId !== hold.id) return;
    await tx.query(sql`UPDATE circulation.transfer SET state = 'cancelled' WHERE id = ${moving.id}`);
    await this.offerNext(tx, hold.itemId, moving.fromLibrary);
  }

  private async moving(tx: Tx, itemId: string): Promise<Moving | null> {
    const [row] = await tx.query<Moving>(sql`
      SELECT t.id, t.state, t.from_library AS "fromLibrary", t.to_library AS "toLibrary", t.hold_id AS "holdId",
             h.person_id AS "personId", l.name AS "to"
        FROM circulation.transfer t
        JOIN iam.library l ON (l.tenant_id, l.id) = (t.tenant_id, t.to_library)
        LEFT JOIN circulation.hold h ON (h.tenant_id, h.id) = (t.tenant_id, t.hold_id) AND h.state = 'waiting'
       WHERE t.item_id = ${itemId} AND t.state IN ('requested','in_transit')`);
    return row ?? null;
  }

  /** Việc nền: đặt trước quá hạn lấy thì hết hiệu lực, cuốn sách chuyển cho người kế tiếp. */
  @BackgroundJob({ name: 'Chuyển đặt trước quá hạn lấy', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  expireHolds(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const gone = await tx.query<{ id: string; itemId: string; personId: string; libraryId: string }>(sql`
        UPDATE circulation.hold SET state = 'expired'
         WHERE id IN (SELECT id FROM circulation.hold WHERE state = 'ready' AND pickup_until < now() ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED)
        RETURNING id, item_id AS "itemId", person_id AS "personId", pickup_library AS "libraryId"`);
      for (const { id, itemId, personId, libraryId } of gone) {
        await emit(tx, 'vn.edu.unilib.hold.expired.v1', `holds/${id}`, who(await this.person(tx, personId)));
        await this.offerNext(tx, itemId, libraryId);
      }
      return gone.length;
    });
  }

  /** Việc nền (docs/03, mục 3.4): lượt đã trả quá 90 ngày, của người hết nợ, bỏ liên kết tới người. */
  @BackgroundJob({ name: 'Ẩn danh lượt mượn cũ', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  anonymize(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query(sql`
        UPDATE circulation.loan SET person_id = NULL
         WHERE id IN (SELECT o.id FROM circulation.loan o
                       WHERE o.person_id IS NOT NULL AND o.returned_at < now() - interval '90 days'
                         AND NOT EXISTS (SELECT FROM iam.person p WHERE p.id = o.person_id AND p.keep_history)
                         AND NOT EXISTS (SELECT FROM circulation.ledger l WHERE l.person_id = o.person_id
                                          GROUP BY l.person_id HAVING sum(l.amount) <> 0)
                       ORDER BY o.returned_at LIMIT 1000)
        RETURNING 1`);
      return rows.length;
    });
  }

  // ------------------------------------------------------------------ phí
  pay(personId: string, body: Record<string, unknown>, user: Principal) {
    const amount = money(body.amount, 'amount');
    const receipt = typeof body.receipt === 'string' ? body.receipt.normalize('NFC').trim() : '';
    if (!REFERENCE.test(receipt)) throw invalid({ receipt: 'Hãy nhập số biên lai (tối đa 64 ký tự)' });
    return this.post(personId, amount, receipt, actorOf(user)).then(({ already, balance }) => ({ already, balance }));
  }

  /** Một khoản thu, dùng chung cho quầy và LedgerPort. Cùng mã giao dịch gửi lại thì không ghi hai lần. */
  async post(personId: string, amount: number, externalRef: string, createdBy: string | null): Promise<Posted> {
    money(amount, 'amount');
    if (!REFERENCE.test(externalRef)) throw invalid({ externalRef: 'Mã giao dịch dài 1 đến 64 ký tự' });
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      await lockPerson(tx, personId);
      const [used] = await tx.query<LedgerEntry & { amount: string }>(sql`
        SELECT id, person_id AS "personId", kind, amount, external_ref AS "externalRef", created_at AS "createdAt"
          FROM circulation.ledger WHERE external_ref = ${externalRef}`);
      if (used) {
        if (used.personId !== personId || used.kind !== 'payment' || Number(used.amount) !== -amount) throw refuse('receipt_used');
        return { entry: toEntry(used), already: true, balance: await this.balance(tx, personId) };
      }
      if (amount > (await this.balance(tx, personId))) throw refuse('over_balance', 422);
      const [row] = await tx.query<LedgerEntry & { amount: string }>(sql`
        INSERT INTO circulation.ledger (person_id, kind, amount, external_ref, created_by)
        VALUES (${personId}, 'payment', ${-amount}, ${externalRef}, ${createdBy})
        RETURNING id, person_id AS "personId", kind, amount, external_ref AS "externalRef", created_at AS "createdAt"`);
      await emit(tx, 'vn.edu.unilib.fee.settled.v1', `patrons/${personId}`, { ...who(person), kind: 'payment', amount });
      await audit(tx, createdBy, 'circulation.fee.payment', personId, { amount, receipt: externalRef });
      return { entry: toEntry(row!), already: false, balance: await this.balance(tx, personId) };
    }).catch(translate);
  }

  waive(personId: string, body: Record<string, unknown>, user: Principal) {
    if (!isManager(user)) throw new ForbiddenException('Chỉ quản lý mượn trả được miễn giảm phí');
    const actor = actorOf(user);
    const amount = money(body.amount, 'amount');
    const note = text(body.note, 500);
    if (!note) throw invalid({ note: 'Hãy ghi lý do miễn giảm' });
    return this.db.transaction(async (tx) => {
      const person = await this.person(tx, personId);
      await lockPerson(tx, personId);
      if (amount > (await this.balance(tx, personId))) throw refuse('over_balance', 422);
      await tx.query(sql`
        INSERT INTO circulation.ledger (person_id, kind, amount, note, created_by) VALUES (${personId}, 'waiver', ${-amount}, ${note}, ${actor})`);
      await emit(tx, 'vn.edu.unilib.fee.settled.v1', `patrons/${personId}`, { ...who(person), kind: 'waiver', amount });
      await audit(tx, actor, 'circulation.fee.waiver', personId, { amount, note });
      return { balance: await this.balance(tx, personId) };
    });
  }

  // ------------------------------------------------------------------ luật
  listRules() {
    return this.db.transaction((tx) => this.rules(tx));
  }

  replaceRules(body: Record<string, unknown>, user: Principal) {
    if (!isManager(user)) throw new ForbiddenException('Chỉ quản lý mượn trả được sửa luật mượn');
    const actor = actorOf(user);
    const raw = Array.isArray(body.rules) ? body.rules : null;
    if (!raw || raw.length > 200) throw invalid({ rules: 'Gửi danh sách luật, tối đa 200 dòng' });
    const errors: Record<string, string> = {};
    const rules = raw.map((value, i) => readRule(value, i, errors));
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const libraries = new Set((await tx.query<{ id: string }>(sql`SELECT id FROM iam.library`)).map(({ id }) => id));
      rules.forEach((rule, i) => { if (rule.libraryId && !libraries.has(rule.libraryId)) errors[`rules.${i}.libraryId`] = 'Không có cơ sở này'; });
      if (Object.keys(errors).length) throw invalid(errors);
      const before = await this.rules(tx);
      await tx.query(sql`DELETE FROM circulation.rule`);
      for (const r of rules) {
        await tx.query(sql`
          INSERT INTO circulation.rule (library_id, affiliation, loan_type, priority, max_loans, loan_days, max_renewals,
                                        fine_per_day, fine_cap, max_holds, hold_pickup_days, max_debt, lost_fee, remind_days)
          VALUES (${r.libraryId}, ${r.affiliation}, ${r.loanType}, ${r.priority}, ${r.maxLoans}, ${r.loanDays}, ${r.maxRenewals},
                  ${r.finePerDay}, ${r.fineCap}, ${r.maxHolds}, ${r.holdPickupDays}, ${r.maxDebt}, ${r.lostFee}, ${r.remindDays})`);
      }
      await audit(tx, actor, 'circulation.rule.replace', 'circulation.rule', { before: before.length, after: rules.length });
      return this.rules(tx);
    });
  }

  // ------------------------------------------------------------------ bạn đọc
  mine(personId: string) {
    return this.db.transaction(async (tx) => {
      const loans = await this.openLoans(tx, personId);
      const keepHistory = await this.keepsHistory(tx, personId);
      return {
        keepHistory,
        history: keepHistory ? await this.history(tx, personId) : [],
        loans: await Promise.all(loans.map(async (loan) => ({ ...(await this.loanView(tx, loan)), whyNotRenew: await this.whyNotRenew(tx, loan) }))),
        holds: await this.holdsOf(tx, personId),
        balance: await this.balance(tx, personId),
        ledger: await this.ledger(tx, personId),
      };
    }).then((view) => ({
      ...view,
      loans: view.loans.map(({ whyNotRenew, ...loan }) => ({ ...loan, renewable: whyNotRenew === null, whyNotRenew: whyNotRenew && MESSAGES[whyNotRenew] })),
    }));
  }

  /** Bạn đọc chọn giữ hay không giữ lịch sử. Tắt đi thì việc nền ẩn danh các lượt đã trả quá 90 ngày như mọi người. */
  setKeepHistory(personId: string, keep: boolean) {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`UPDATE iam.person SET keep_history = ${keep} WHERE id = ${personId}`);
      await recordConsent(tx, personId, 'history', keep);
      await audit(tx, personId, 'circulation.history.keep', personId, { keep });
      return { keepHistory: keep };
    });
  }

  private async keepsHistory(tx: Tx, personId: string): Promise<boolean> {
    const [row] = await tx.query<{ keep: boolean }>(sql`SELECT keep_history AS keep FROM iam.person WHERE id = ${personId}`);
    return row?.keep ?? false;
  }

  private history(tx: Tx, personId: string) {
    return tx.query(sql`
      SELECT o.id, repository.shown_title(c.tenant_id, c.id, c.title) AS title, c.id AS "instanceId", o.checked_out_at AS "checkedOutAt", o.returned_at AS "returnedAt", o.outcome
        FROM circulation.loan o JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id)
        JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
       WHERE o.person_id = ${personId} AND o.returned_at IS NOT NULL ORDER BY o.returned_at DESC, o.id LIMIT 100`);
  }

  // ------------------------------------------------------------------ dùng chung
  private async person(tx: Tx, id: string): Promise<Person> {
    const [person] = await tx.query<Person>(sql`
      SELECT id, full_name AS "fullName", external_id AS "externalId", email, status FROM iam.person WHERE id = ${id}`);
    if (!person) throw new NotFoundException('Không có bạn đọc này');
    return person;
  }

  private async affiliations(tx: Tx, personId: string): Promise<string[]> {
    const rows = await tx.query<{ kind: string }>(sql`
      SELECT DISTINCT kind FROM iam.affiliation WHERE person_id = ${personId} AND valid @> current_date ORDER BY kind`);
    return rows.map(({ kind }) => kind);
  }

  private async item(tx: Tx, barcode: string): Promise<Item | null> {
    const [item] = await tx.query<Item>(sql`
      SELECT i.id, i.instance_id AS "instanceId", i.library_id AS "libraryId", i.barcode, i.loan_type AS "loanType", i.condition, repository.shown_title(c.tenant_id, c.id, c.title) AS title
        FROM catalog.item i JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
       WHERE i.barcode = ${barcode} OR i.rfid_uid = ${barcode} ORDER BY i.barcode = ${barcode} DESC LIMIT 1`);
    return item ?? null;
  }

  private async rules(tx: Tx): Promise<Rule[]> {
    const rows = await tx.query<Record<string, unknown>>(sql`
      SELECT id, library_id AS "libraryId", affiliation, loan_type AS "loanType", priority, max_loans AS "maxLoans",
             loan_days AS "loanDays", max_renewals AS "maxRenewals", fine_per_day AS "finePerDay", fine_cap AS "fineCap",
             max_holds AS "maxHolds", hold_pickup_days AS "holdPickupDays", max_debt AS "maxDebt", lost_fee AS "lostFee",
             remind_days AS "remindDays"
        FROM circulation.rule ORDER BY priority DESC, id`);
    return rows.map(toRule);
  }

  private async loan(tx: Tx, id: string): Promise<Loan | null> {
    const [row] = await tx.query<Omit<Loan, 'rule'> & { rule: Record<string, unknown> }>(sql`
      SELECT id, item_id AS "itemId", person_id AS "personId", library_id AS "libraryId", due_at AS "dueAt", renewals,
             rule_snapshot AS rule, due_at < now() AS overdue
        FROM circulation.loan WHERE id = ${id} AND returned_at IS NULL`);
    return row ? { ...row, rule: toRule(row.rule) } : null;
  }

  private async openLoans(tx: Tx, personId: string): Promise<Loan[]> {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT id FROM circulation.loan WHERE person_id = ${personId} AND returned_at IS NULL ORDER BY due_at, id`);
    return (await Promise.all(rows.map(({ id }) => this.loan(tx, id)))).filter((loan): loan is Loan => loan !== null);
  }

  private async loanView(tx: Tx, loan: Loan) {
    const [info] = (await tx.query<{ barcode: string; title: string; instanceId: string; checkedOutAt: string; library: Record<string, string> }>(sql`
      SELECT i.barcode, repository.shown_title(c.tenant_id, c.id, c.title) AS title, c.id AS "instanceId", o.checked_out_at AS "checkedOutAt", l.name AS library
        FROM circulation.loan o JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id)
        JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
        JOIN iam.library l ON (l.tenant_id, l.id) = (o.tenant_id, o.library_id)
       WHERE o.id = ${loan.id}`)) as [{ barcode: string; title: string; instanceId: string; checkedOutAt: string; library: Record<string, string> }];
    return {
      id: loan.id, ...info, dueAt: loan.dueAt, overdue: loan.overdue, renewals: loan.renewals,
      maxRenewals: loan.rule.maxRenewals, finePerDay: loan.rule.finePerDay, lostFee: loan.rule.lostFee,
    };
  }

  private holdsOf(tx: Tx, personId: string) {
    return tx.query<{ id: string; title: string; instanceId: string; state: string; pickupUntil: string | null; library: Record<string, string>; position: number | null; placedAt: string; inTransit: boolean }>(sql`
      SELECT h.id, repository.shown_title(c.tenant_id, c.id, c.title) AS title, c.id AS "instanceId", h.state, h.pickup_until AS "pickupUntil", l.name AS library, h.placed_at AS "placedAt",
             EXISTS (SELECT FROM circulation.transfer t WHERE (t.tenant_id, t.hold_id) = (h.tenant_id, h.id) AND t.state IN ('requested','in_transit')) AS "inTransit",
             CASE WHEN h.state = 'waiting' THEN (SELECT count(*)::int FROM circulation.hold q
                    WHERE (q.tenant_id, q.instance_id, q.pickup_library) = (h.tenant_id, h.instance_id, h.pickup_library)
                      AND q.state = 'waiting' AND (q.placed_at, q.id) <= (h.placed_at, h.id)) END AS position
        FROM circulation.hold h JOIN catalog.instance c ON (c.tenant_id, c.id) = (h.tenant_id, h.instance_id)
        JOIN iam.library l ON (l.tenant_id, l.id) = (h.tenant_id, h.pickup_library)
       WHERE h.person_id = ${personId} AND h.state IN ('waiting','ready') ORDER BY h.state = 'ready' DESC, h.placed_at`);
  }

  private async ledger(tx: Tx, personId: string) {
    const rows = await tx.query<{ id: string; kind: string; amount: string; note: string | null; receipt: string | null; createdAt: string; title: string | null }>(sql`
      SELECT g.id, g.kind, g.amount, g.note, g.external_ref AS receipt, g.created_at AS "createdAt",
             CASE WHEN o.person_id IS NOT NULL THEN repository.shown_title(c.tenant_id, c.id, c.title) END AS title
        FROM circulation.ledger g
        LEFT JOIN circulation.loan o ON (o.tenant_id, o.id) = (g.tenant_id, g.loan_id)
        LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id)
        LEFT JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
       WHERE g.person_id = ${personId} ORDER BY g.created_at DESC, g.id DESC LIMIT 100`);
    return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
  }

  private async balance(tx: Tx, personId: string): Promise<number> {
    const [{ sum }] = (await tx.query<{ sum: string }>(sql`
      SELECT coalesce(sum(amount), 0) AS sum FROM circulation.ledger WHERE person_id = ${personId}`)) as [{ sum: string }];
    return Number(sum);
  }
}

const REFERENCE = /^[^\p{C}]{1,64}$/u;
const who = (person: Person) => ({ personId: person.id, personCode: person.externalId });
const toEntry = (row: LedgerEntry & { amount: string | number }): LedgerEntry =>
  ({ ...row, amount: Number(row.amount), createdAt: new Date(row.createdAt).toISOString() });

const decided = (code: Refusal, rule: Rule | null = null, message = MESSAGES[code]): Decision => ({ ok: false, code, message, rule, dueAt: null });

/** Hai quầy cùng phục vụ một người: lần lượt, để không vượt số cuốn hay thu quá số nợ. */
const lockPerson = (tx: Tx, personId: string) =>
  tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended('circulation.person:' || ${tx.tenantId}::text || ${personId}::text, 0))`);

/** Hai yêu cầu cùng lúc mà CSDL chặn người đến sau: báo bằng mã như khi kiểm trước. */
function translate(error: unknown): never {
  const code = (error as { code?: string; constraint?: string }).code;
  if (code === 'UL201') throw refuse('held_for_other');
  if (code === 'UL204' || code === 'UL205') throw refuse('not_loanable', 409, IN_TRANSIT);
  if (code === 'UL206') throw refuse('not_loanable', 409, 'Cuốn này đang cho thư viện khác mượn (liên thư viện)'); // docs/database/schema/44-ill.sql
  const constraint = (error as { constraint?: string }).constraint;
  if (code === '23505' && constraint === 'one_open_loan_per_item') throw refuse('already_on_loan');
  // Hai người cùng gửi một mã giao dịch cho hai bạn đọc khác nhau.
  if (code === '23505' && constraint === 'ledger_tenant_id_external_ref_key') throw refuse('receipt_used');
  throw error;
}

function toRule(row: Record<string, unknown>): Rule {
  const n = (key: string) => Number(row[key]);
  return {
    ...(typeof row.id === 'string' && { id: row.id }),
    libraryId: (row.libraryId as string | null) ?? null,
    affiliation: (row.affiliation as string | null) ?? null,
    loanType: (row.loanType as string | null) ?? null,
    priority: n('priority'), maxLoans: n('maxLoans'), loanDays: n('loanDays'), maxRenewals: n('maxRenewals'),
    finePerDay: n('finePerDay'), fineCap: row.fineCap === null || row.fineCap === undefined ? null : n('fineCap'),
    maxHolds: n('maxHolds'), holdPickupDays: n('holdPickupDays'), maxDebt: n('maxDebt'), lostFee: n('lostFee'),
    remindDays: row.remindDays === undefined ? 2 : n('remindDays'),
  };
}

function readRule(value: unknown, i: number, errors: Record<string, string>): Rule {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const at = (key: string) => `rules.${i}.${key}`;
  const int = (key: string, min: number, max: number, fallback?: number) => {
    const v = raw[key] ?? fallback;
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) errors[at(key)] = `Số nguyên từ ${min} đến ${max.toLocaleString('vi')}`;
    return v as number;
  };
  const pick = (key: string, allowed: readonly string[]) => {
    const v = raw[key] ?? null;
    if (v !== null && !allowed.includes(v as string)) errors[at(key)] = 'Hãy chọn một mục trong danh sách';
    return v as string | null;
  };
  const libraryId = raw.libraryId ?? null;
  if (libraryId !== null && !(typeof libraryId === 'string' && UUID.test(libraryId))) errors[at('libraryId')] = 'Hãy chọn cơ sở';
  const finePerDay = int('finePerDay', 0, 10_000_000, 0);
  const fineCap = raw.fineCap === null || raw.fineCap === undefined ? null : int('fineCap', 0, MAX_AMOUNT);
  if (fineCap !== null && Number.isInteger(finePerDay) && fineCap < finePerDay) errors[at('fineCap')] = 'Trần phạt không nhỏ hơn mức phạt một ngày';
  return {
    libraryId: (libraryId as string | null)?.toLowerCase() ?? null,
    affiliation: pick('affiliation', AFFILIATIONS),
    loanType: pick('loanType', LOAN_TYPES),
    priority: int('priority', 0, 1000),
    maxLoans: int('maxLoans', 0, 200),
    loanDays: int('loanDays', 0, 366),
    maxRenewals: int('maxRenewals', 0, 20),
    finePerDay,
    fineCap,
    maxHolds: int('maxHolds', 0, 100, 5),
    holdPickupDays: int('holdPickupDays', 1, 60, 3),
    maxDebt: int('maxDebt', 0, MAX_AMOUNT, 0),
    lostFee: int('lostFee', 0, MAX_AMOUNT, 0),
    remindDays: int('remindDays', 0, 30, 2),
  };
}

function money(value: unknown, key: string, zeroOk = false): number {
  const amount = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(amount) || (amount as number) < (zeroOk ? 0 : 1) || (amount as number) > MAX_AMOUNT) {
    throw invalid({ [key]: `Số tiền là số nguyên đồng, từ ${zeroOk ? 0 : 1} đến ${MAX_AMOUNT.toLocaleString('vi')}` });
  }
  return amount as number;
}

function text(value: unknown, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) return '';
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function uuid(value: unknown, key: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid({ [key]: 'Mã không hợp lệ' });
  return value.toLowerCase();
}
