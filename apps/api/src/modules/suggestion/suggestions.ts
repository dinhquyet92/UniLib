import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { activeUnit, createRequest, openRequestsByIsbn } from '../acquisition/public/requests.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { findByIdentifier, findByTitle, type KnownRecord } from '../catalog/public/lookup.js';
import type { Features } from '../events/public/features.js';
import type { Notifier } from '../notification/public/notify.js';
import { check, type Errors, identifierOf, KINDS, type Kind, line, type Raw, reasonOf, url, year } from './input.js';
import { DECIDED } from './templates.js';

/** Cờ dùng chung với mua bổ sung (acquisitions.ts, module acquisition khai). */
export const FEATURE = 'acquisitions';

/** Hạn mức chống lạm dụng (docs/dac-ta/serials-bo-sung.md, mục 3.5). Là hằng số trong mã, chưa cho trường chỉnh. */
export const LIMITS = { pending: 3, perWindow: 10, lecturerPerWindow: 20, windowDays: 30, repeatDays: 180 } as const;
export const MATCHES = 5;
const DAY = 24 * 60 * 60 * 1000;

const refuse = (code: string, message: string, more: object = {}) => new ConflictException({ code, message, ...more });
const date = (at: Date) => new Intl.DateTimeFormat('vi', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(at);

export type Status = 'submitted' | 'reviewing' | 'accepted' | 'declined' | 'duplicate' | 'withdrawn';
const WAITING = ['submitted', 'reviewing'] as const;

interface Row extends Record<string, unknown> {
  readonly id: string;
  readonly kind: Kind;
  readonly title: string;
  readonly author: string | null;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly identifier: string | null;
  readonly url: string | null;
  readonly reason: string | null;
  readonly unitCode: string | null;
  readonly needCopies: boolean;
  readonly status: Status;
  readonly declineReason: string | null;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
}

/** Đề nghị mua của bạn đọc và giảng viên (docs/dac-ta/serials-bo-sung.md, mục 3.5). */
export class Suggestions {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly notifier: Notifier,
  ) {}

  private async requireOn(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng mua bổ sung đang tắt. Quản trị trường bật ở mục Tính năng.');
  }

  /** Giảng viên có hạn mức cao hơn: có quan hệ `lecturer` đang hiệu lực. Không có thì coi như bạn đọc thường. */
  private async cap(tx: Tx, personId: string): Promise<number> {
    const [row] = await tx.query<{ lecturer: boolean }>(sql`
      SELECT EXISTS (SELECT FROM iam.affiliation WHERE person_id = ${personId} AND kind = 'lecturer' AND valid @> current_date) AS lecturer`);
    return row?.lecturer ? LIMITS.lecturerPerWindow : LIMITS.perWindow;
  }

  /** Số đang chờ, số đã gửi trong cửa sổ, và ngày được gửi tiếp nếu đang chạm hạn mức. */
  private async quota(tx: Tx, personId: string) {
    const cap = await this.cap(tx, personId);
    const [row] = await tx.query<{ pending: number; recent: number; oldest: Date | null }>(sql`
      SELECT count(*) FILTER (WHERE status IN ('submitted','reviewing'))::int AS pending,
             count(*) FILTER (WHERE created_at > now() - make_interval(days => ${LIMITS.windowDays}))::int AS recent,
             min(created_at) FILTER (WHERE created_at > now() - make_interval(days => ${LIMITS.windowDays})) AS oldest
        FROM acquisition.person_suggestion WHERE person_id = ${personId}`);
    const { pending, recent, oldest } = row ?? { pending: 0, recent: 0, oldest: null };
    return {
      pending, pendingLimit: LIMITS.pending, recent, windowLimit: cap, windowDays: LIMITS.windowDays,
      // Ngày cửa sổ nhả một chỗ: đề nghị cũ nhất trong cửa sổ hết 30 ngày. Hạn mức "đang chờ" thì chỉ thư viện trả lời hay rút bớt mới mở.
      nextAt: recent >= cap && oldest ? new Date(oldest.getTime() + LIMITS.windowDays * DAY) : null,
    };
  }

  /** Gửi một đề nghị. Gửi lại cùng requestKey (hai tab, bấm hai lần) cho lại đúng đề nghị đã tạo, không tạo thêm. */
  async submit(user: Principal, body: Raw) {
    await this.requireOn();
    const personId = actorOf(user);
    const errors: Errors = {};
    const kind = typeof body.kind === 'string' && (KINDS as readonly string[]).includes(body.kind) ? (body.kind as Kind) : null;
    if (!kind) errors.kind = 'Hãy chọn loại tài liệu';
    const title = line(errors, body, 'title', 500, 'Hãy nhập nhan đề');
    const author = line(errors, body, 'author', 300);
    const publisher = line(errors, body, 'publisher', 300);
    const { value: identifier } = identifierOf(errors, body, kind);
    const link = url(errors, body);
    const publishedYear = year(errors, body);
    const reason = reasonOf(errors, body);
    const unitCode = line(errors, body, 'unitCode', 30);
    const needCopies = body.needCopies === true;
    if (body.needCopies !== undefined && typeof body.needCopies !== 'boolean') errors.needCopies = 'Giá trị không hợp lệ';
    const key = line(errors, body, 'requestKey', 128, 'Thiếu khoá gửi lại');
    check(errors);
    return this.db.transaction(async (tx) => {
      if (unitCode && !(await activeUnit(tx, unitCode))) throw invalid({ unitCode: 'Khoa này không còn trong danh mục' });
      // Khoá dòng người: hai tab cùng gửi xếp hàng, tab sau đếm thấy đề nghị của tab trước. NO KEY UPDATE để không chặn việc khác
      // của chính người này (mượn, đặt trước) vốn chỉ giữ khoá khoá ngoại.
      await tx.query(sql`SELECT 1 FROM iam.person WHERE id = ${personId} FOR NO KEY UPDATE`);

      const [seen] = await tx.query<{ id: string; kind: string; title: string; identifier: string | null; status: Status }>(sql`
        SELECT id, kind, title, identifier, status FROM acquisition.person_suggestion WHERE person_id = ${personId} AND request_key = ${key}`);
      if (seen) {
        if (seen.kind !== kind || seen.title !== title || seen.identifier !== identifier) {
          throw refuse('idempotency_mismatch', 'Khoá gửi lại này đã dùng cho một đề nghị khác. Tải lại trang rồi gửi lại.');
        }
        return { id: seen.id, status: seen.status, repeated: true };
      }

      if (identifier) {
        const [earlier] = await tx.query<{ id: string; status: Status; createdAt: Date }>(sql`
          SELECT id, status, created_at AS "createdAt" FROM acquisition.person_suggestion
           WHERE person_id = ${personId} AND identifier = ${identifier} AND status <> 'withdrawn'
             AND created_at > now() - make_interval(days => ${LIMITS.repeatDays})
           ORDER BY created_at DESC LIMIT 1`);
        if (earlier) {
          const again = new Date(earlier.createdAt.getTime() + LIMITS.repeatDays * DAY);
          throw refuse('duplicate_recent', `Bạn đã đề nghị tài liệu này ngày ${date(earlier.createdAt)}. Có thể gửi lại sau ngày ${date(again)}.`,
            { earlier: { id: earlier.id, status: earlier.status, createdAt: earlier.createdAt }, nextAt: again });
        }
      }

      const quota = await this.quota(tx, personId);
      if (quota.pending >= quota.pendingLimit) {
        throw refuse('limit_reached', `Bạn đang có ${quota.pending} đề nghị chờ thư viện trả lời, tối đa ${quota.pendingLimit}. Hãy chờ thư viện trả lời hoặc rút bớt một đề nghị.`, { reason: 'pending', ...quota });
      }
      if (quota.recent >= quota.windowLimit) {
        throw refuse('limit_reached', `Trong ${quota.windowDays} ngày bạn gửi tối đa ${quota.windowLimit} đề nghị và đã đủ. Có thể gửi tiếp từ ngày ${date(quota.nextAt!)}.`, { reason: 'window', ...quota });
      }

      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO acquisition.person_suggestion (person_id, request_key, kind, title, author, publisher, published_year, identifier, url, reason, unit_code, need_copies)
        VALUES (${personId}, ${key}, ${kind}, ${title}, ${author}, ${publisher}, ${publishedYear}, ${identifier}, ${link}, ${reason}, ${unitCode}, ${needCopies})
        RETURNING id`);
      // Nhật ký không chép chữ bạn đọc viết (nhan đề, lý do): chỉ loại và khoa.
      await audit(tx, personId, 'suggestion.submit', `suggestion:${row!.id}`, { kind, unitCode });
      return { id: row!.id, status: 'submitted' as const, repeated: false };
    });
  }

  /** Đề nghị của chính người gọi, kèm hạn mức còn lại. Cờ tắt thì chỉ báo tắt. */
  async mine(user: Principal) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, suggestions: [], quota: null };
    const personId = actorOf(user);
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Row & { instanceTitle: string | null; instanceId: string | null }>(sql`
        SELECT s.id, s.kind, s.title, s.author, s.publisher, s.published_year AS "publishedYear", s.identifier, s.url, s.reason,
               s.unit_code AS "unitCode", s.need_copies AS "needCopies", s.status, s.decline_reason AS "declineReason",
               s.created_at AS "createdAt", s.decided_at AS "decidedAt",
               i.id AS "instanceId", i.title AS "instanceTitle"
          FROM acquisition.person_suggestion s
          LEFT JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id) AND i.visibility = 'public'
         WHERE s.person_id = ${personId}
         ORDER BY s.created_at DESC, s.id DESC LIMIT 100`);
      return { enabled, suggestions: rows, quota: await this.quota(tx, personId) };
    });
  }

  /** Rút đề nghị khi thư viện chưa xem. */
  async withdraw(user: Principal, id: string) {
    await this.requireOn();
    const personId = actorOf(user);
    return this.db.transaction(async (tx) => {
      const moved = await tx.query(sql`
        UPDATE acquisition.person_suggestion SET status = 'withdrawn'
         WHERE id = ${id} AND person_id = ${personId} AND status = 'submitted' RETURNING id`);
      if (!moved.length) {
        const [own] = await tx.query(sql`SELECT 1 FROM acquisition.person_suggestion WHERE id = ${id} AND person_id = ${personId}`);
        if (!own) throw new NotFoundException();
        throw refuse('wrong_status', 'Thư viện đã xem đề nghị này nên không rút được nữa. Tải lại trang để xem.');
      }
      await audit(tx, personId, 'suggestion.withdraw', `suggestion:${id}`, {});
      await this.notifier.cancel(`suggestions/${id}`);
      return { id, status: 'withdrawn' as const };
    });
  }

  /**
   * "Thư viện đã có tài liệu này": tối đa MATCHES biểu ghi công khai trùng số định danh hoặc nhan đề. Không bao giờ trả biểu
   * ghi đang biên mục: để bạn đọc khỏi biết thư viện đang mua gì.
   */
  async check(user: Principal, query: Raw) {
    actorOf(user);
    const errors: Errors = {};
    const kind = typeof query.kind === 'string' && (KINDS as readonly string[]).includes(query.kind) ? (query.kind as Kind) : null;
    const { value, scheme } = identifierOf(errors, query, kind);
    const title = line(errors, query, 'title', 500);
    // Số đang gõ dở chưa đúng thì cứ bỏ qua, không báo lỗi giữa chừng.
    const found: KnownRecord[] = [];
    await this.db.transaction(async (tx) => {
      if (value && scheme) found.push(...(await findByIdentifier(tx, scheme, value, { publicOnly: true, limit: MATCHES })));
      if (title && found.length < MATCHES) found.push(...(await findByTitle(tx, title, { publicOnly: true, limit: MATCHES })));
    });
    const seen = new Set<string>();
    const matches = found.filter(({ id }) => !seen.has(id) && !!seen.add(id)).slice(0, MATCHES).map(({ id, title: name, kind: type }) => ({ id, title: name, kind: type }));
    return { matches };
  }

  // ---- Phía thủ thư ----

  /** Hàng chờ: đề nghị chưa trả lời, cũ trước, kèm người đề nghị, đề nghị khác cùng ISBN và biểu ghi trùng. */
  async queue() {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, rows: [], units: [] };
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Row & { person: string; groups: string[]; others: number }>(sql`
        SELECT s.id, s.kind, s.title, s.author, s.publisher, s.published_year AS "publishedYear", s.identifier, s.url, s.reason,
               s.unit_code AS "unitCode", s.need_copies AS "needCopies", s.status, s.decline_reason AS "declineReason",
               s.created_at AS "createdAt", s.decided_at AS "decidedAt",
               p.full_name AS person,
               coalesce((SELECT array_agg(DISTINCT a.kind || coalesce(':' || a.org_unit, '')) FROM iam.affiliation a
                          WHERE a.person_id = s.person_id AND a.valid @> current_date), '{}') AS groups,
               (SELECT count(*)::int FROM acquisition.person_suggestion o
                 WHERE s.identifier IS NOT NULL AND o.identifier = s.identifier AND o.id <> s.id AND o.status NOT IN ('withdrawn','declined')) AS others
          FROM acquisition.person_suggestion s JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.person_id)
         WHERE s.status IN ('submitted','reviewing')
         ORDER BY s.created_at, s.id LIMIT 200`);
      const out = [];
      for (const row of rows) {
        const isbn = row.identifier && /^\d{13}$/.test(row.identifier) ? row.identifier : null;
        const records: KnownRecord[] = [];
        if (row.identifier) records.push(...(await findByIdentifier(tx, isbn ? 'isbn' : 'issn', row.identifier, { publicOnly: false, limit: MATCHES })));
        if (records.length < MATCHES) records.push(...(await findByTitle(tx, row.title, { publicOnly: false, limit: MATCHES })));
        const seen = new Set<string>();
        out.push({
          ...row,
          requests: isbn ? await openRequestsByIsbn(tx, isbn, MATCHES) : [],
          records: records.filter(({ id }) => !seen.has(id) && !!seen.add(id)).slice(0, MATCHES),
        });
      }
      const units = await tx.query(sql`SELECT code, name->>'vi' AS name, active FROM iam.org_unit ORDER BY position, code`);
      return { enabled, rows: out, units };
    });
  }

  /** Chuyển một đề nghị từ chờ sang trạng thái đã trả lời. UPDATE ... WHERE status: hai thủ thư bấm cùng lúc thì một người thấy wrong_status. */
  private async answer(id: string, user: Principal, work: (tx: Tx, row: Row & { personId: string; fullName: string }, actor: string) => Promise<{ set: Record<string, unknown>; status: 'accepted' | 'declined' | 'duplicate' }>) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Row & { personId: string; fullName: string }>(sql`
        SELECT s.id, s.person_id AS "personId", p.full_name AS "fullName", s.kind, s.title, s.author, s.publisher, s.published_year AS "publishedYear",
               s.identifier, s.url, s.reason, s.unit_code AS "unitCode", s.need_copies AS "needCopies", s.status, s.decline_reason AS "declineReason",
               s.created_at AS "createdAt", s.decided_at AS "decidedAt"
          FROM acquisition.person_suggestion s JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.person_id)
         WHERE s.id = ${id}`);
      if (!row) throw new NotFoundException();
      if (!(WAITING as readonly string[]).includes(row.status)) throw refuse('wrong_status', 'Đề nghị này đã được xử lý. Tải lại trang để xem.');
      const { set, status } = await work(tx, row, actor);
      const moved = await tx.query<{ personId: string }>(sql`
        UPDATE acquisition.person_suggestion
           SET status = ${status}, decided_by = ${actor}, decided_at = now(),
               decline_reason = ${(set.declineReason as string | undefined) ?? null},
               request_id = ${(set.requestId as string | undefined) ?? null},
               instance_id = ${(set.instanceId as string | undefined) ?? null}
         WHERE id = ${id} AND status IN ('submitted','reviewing') RETURNING person_id AS "personId"`);
      // Người kia nhanh hơn một nhịp: huỷ luôn việc work() đã ghi (đề nghị mua vừa tạo).
      if (!moved.length) throw refuse('wrong_status', 'Đề nghị này đã được xử lý. Tải lại trang để xem.');
      // Nhật ký chỉ ghi kết quả, không chép nhan đề hay lý do bạn đọc viết, cũng không chép lời của thủ thư.
      await audit(tx, actor, `suggestion.${status}`, `suggestion:${id}`, { requestId: (set.requestId as string | undefined) ?? null, instanceId: (set.instanceId as string | undefined) ?? null });
      await this.notifier.cancel(`suggestions/${id}`);
      await this.notifier.send({ personId: row.personId, template: DECIDED, data: { status }, ref: `suggestions/${id}` });
      return { id, status, requestId: (set.requestId as string | undefined) ?? null };
    });
  }

  accept(id: string, user: Principal, body: Raw) {
    const errors: Errors = {};
    const unitCode = line(errors, body, 'unitCode', 30, 'Hãy chọn khoa');
    const quantity = body.quantity;
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) errors.quantity = 'Số bản từ 1 đến 1000';
    const price = body.unitPrice;
    if (typeof price !== 'number' || !Number.isSafeInteger(price) || price < 0 || price > 1e9) errors.unitPrice = 'Đơn giá là số đồng nguyên, không âm';
    check(errors);
    return this.answer(id, user, async (tx, row, actor) => {
      if (!(await activeUnit(tx, unitCode!))) throw invalid({ unitCode: 'Khoa này không còn trong danh mục' });
      const isbn = row.identifier && /^\d{13}$/.test(row.identifier) ? row.identifier : null;
      const requestId = await createRequest(tx, {
        unitCode: unitCode!, title: row.title, authors: row.author ? [row.author] : [], publisher: row.publisher, publishedYear: row.publishedYear,
        isbn, quantity: quantity as number, unitPrice: price as number, requester: row.fullName,
      }, actor);
      return { status: 'accepted', set: { requestId } };
    });
  }

  decline(id: string, user: Principal, body: Raw) {
    const errors: Errors = {};
    const reason = line(errors, body, 'reason', 500, 'Hãy ghi lý do từ chối');
    check(errors);
    return this.answer(id, user, async () => ({ status: 'declined', set: { declineReason: reason } }));
  }

  duplicate(id: string, user: Principal, body: Raw) {
    const errors: Errors = {};
    const instanceId = typeof body.instanceId === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.instanceId) ? body.instanceId : null;
    if (!instanceId) errors.instanceId = 'Hãy chọn biểu ghi thư viện đã có';
    check(errors);
    return this.answer(id, user, async (tx) => {
      const [found] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} AND visibility <> 'withdrawn'`);
      if (!found) throw invalid({ instanceId: 'Không tìm thấy biểu ghi này' });
      return { status: 'duplicate', set: { instanceId } };
    });
  }
}
