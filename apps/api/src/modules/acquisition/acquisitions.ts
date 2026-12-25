import { ConflictException, NotFoundException } from '@nestjs/common';
import type { AcquisitionEvents } from '@unilib/contracts/events/acquisition';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { createDraft } from '../catalog/public/draft.js';
import { unmetSearches } from '../discovery/public/unmet.js';
import { emitter } from '../events/public/emit.js';
import type { Features } from '../events/public/features.js';
import { actorOf, check, type Errors, integer, invalid, isbn, type Raw, text } from './input.js';
import { spendByUnit } from './public/spend.js';

export const FEATURE = 'acquisitions';

/** Năm ngân sách hiện tại theo giờ Việt Nam. */
export const currentYear = () => Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()));

const emit = emitter<AcquisitionEvents>();
const refuse = (code: string, message: string, more: object = {}) => new ConflictException({ code, message, ...more });
const money = (value: number) => `${value.toLocaleString('vi')} đ`;

interface Request extends Record<string, unknown> {
  readonly id: string;
  readonly unitCode: string;
  readonly title: string;
  readonly authors: string[];
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly isbn: string | null;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly status: 'submitted' | 'approved' | 'rejected' | 'ordered' | 'received' | 'cancelled';
  readonly orderId: string | null;
  readonly instanceId: string | null;
}

/** Đề nghị, duyệt theo ngân sách, đơn đặt, nhận sách (docs/dac-ta/acquisition.md). */
export class AcquisitionDesk {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  private async requireOn(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng mua bổ sung đang tắt. Quản trị trường bật ở mục Tính năng.');
  }

  async overview(year: number) {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const units = await tx.query(sql`SELECT code, name->>'vi' AS name, active FROM iam.org_unit ORDER BY position, code`);
      // Việc còn dang dở hiện hết; việc đã đóng chỉ hiện 100 mục mới nhất.
      const requests = await tx.query(sql`
        WITH shown AS (
          SELECT id FROM acquisition.request WHERE status IN ('submitted','approved','ordered')
           UNION ALL
          (SELECT id FROM acquisition.request WHERE status IN ('rejected','received','cancelled') ORDER BY created_at DESC LIMIT 100))
        SELECT r.id, r.unit_code AS "unitCode", r.title, r.authors, r.publisher, r.published_year AS "publishedYear", r.isbn,
               r.quantity, r.unit_price::float8 AS "unitPrice", r.requester, r.reason, r.status, r.note, r.order_id AS "orderId",
               r.instance_id AS "instanceId", r.created_at AS "createdAt",
               coalesce((SELECT sum(c.quantity) FROM acquisition.receipt c WHERE (c.tenant_id, c.request_id) = (r.tenant_id, r.id)), 0)::int AS received
          FROM acquisition.request r JOIN shown USING (id)
         ORDER BY r.created_at DESC, r.id DESC`);
      const orders = await tx.query(sql`
        SELECT o.id, o.vendor, o.note, o.created_at AS "createdAt",
               (SELECT count(*)::int FROM acquisition.request r WHERE (r.tenant_id, r.order_id) = (o.tenant_id, o.id)) AS lines,
               (SELECT count(*)::int FROM acquisition.request r
                 WHERE (r.tenant_id, r.order_id) = (o.tenant_id, o.id) AND r.status = 'ordered') AS waiting
          FROM acquisition.purchase_order o ORDER BY o.created_at DESC, o.id DESC LIMIT 100`);
      return {
        enabled, year, units, requests, orders,
        spend: await spendByUnit(tx, year),
        suggestions: await unmetSearches(tx, 20),
      };
    });
  }

  async setBudget(unit: string, year: number, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const amount = integer(errors, body, 'amount', 0, 1e12, 'Ngân sách là số đồng nguyên, không âm');
    if (!(year >= 2000 && year <= 2200)) errors.year = 'Năm không hợp lệ';
    check(errors);
    return this.db.transaction(async (tx) => {
      await this.unit(tx, unit);
      await tx.query(sql`
        INSERT INTO acquisition.budget (unit_code, year, amount, updated_by) VALUES (${unit}, ${year}, ${amount}, ${actor})
        ON CONFLICT (tenant_id, unit_code, year) DO UPDATE SET amount = EXCLUDED.amount, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, actor, 'acquisition.budget.set', `org_unit:${unit}`, { year, amount });
      return { unitCode: unit, year, amount };
    });
  }

  async create(body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const unitCode = text(errors, body, 'unitCode', 30, 'Hãy chọn khoa');
    const title = text(errors, body, 'title', 1000, 'Hãy nhập nhan đề');
    const publisher = text(errors, body, 'publisher', 300);
    const requester = text(errors, body, 'requester', 200);
    const reason = text(errors, body, 'reason', 500);
    const code = isbn(errors, body);
    const quantity = integer(errors, body, 'quantity', 1, 1000, 'Số bản từ 1 đến 1000');
    const unitPrice = integer(errors, body, 'unitPrice', 0, 1e9, 'Đơn giá là số đồng nguyên, không âm');
    const year = body.publishedYear == null ? null : integer(errors, body, 'publishedYear', 1000, 2200, 'Năm gồm bốn chữ số');
    const authors = body.authors ?? [];
    if (!Array.isArray(authors) || authors.length > 20 || !authors.every((a) => typeof a === 'string' && a.length <= 300)) errors.authors = 'Danh sách tác giả không hợp lệ';
    check(errors);
    const names = (authors as string[]).map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return this.db.transaction(async (tx) => {
      await this.unit(tx, unitCode!, true);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO acquisition.request (unit_code, title, authors, publisher, published_year, isbn, quantity, unit_price, requester, reason, created_by)
        VALUES (${unitCode}, ${title}, ${names}, ${publisher}, ${year}, ${code}, ${quantity}, ${unitPrice}, ${requester}, ${reason}, ${actor})
        RETURNING id`);
      await audit(tx, actor, 'acquisition.request.create', `request:${row!.id}`, { unitCode, quantity, unitPrice });
      return { id: row!.id };
    });
  }

  private async unit(tx: Tx, code: string, active = false): Promise<void> {
    const [row] = await tx.query<{ active: boolean }>(sql`SELECT active FROM iam.org_unit WHERE code = ${code}`);
    if (!row || (active && !row.active)) throw invalid({ unitCode: 'Khoa này không còn trong danh mục' });
  }

  private async lock(tx: Tx, id: string): Promise<Request> {
    const [row] = await tx.query<Request>(sql`
      SELECT id, unit_code AS "unitCode", title, authors, publisher, published_year AS "publishedYear", isbn, quantity,
             unit_price::float8 AS "unitPrice", status, order_id AS "orderId", instance_id AS "instanceId"
        FROM acquisition.request WHERE id = ${id} FOR UPDATE`);
    if (!row) throw new NotFoundException();
    return row;
  }

  async decide(id: string, decision: 'approve' | 'reject' | 'cancel', body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const note = text(errors, body, 'note', 500, decision === 'reject' ? 'Hãy ghi lý do từ chối' : undefined);
    check(errors);
    return this.db.transaction(async (tx) => {
      const request = await this.lock(tx, id);
      const allowed = decision === 'cancel' ? ['submitted', 'approved', 'ordered'] : ['submitted'];
      if (!allowed.includes(request.status)) throw refuse('wrong_status', 'Đề nghị này đã được xử lý. Tải lại trang để xem.');
      const year = decision === 'approve' ? currentYear() : null;
      if (year !== null) await this.withinBudget(tx, request, year);
      const status = { approve: 'approved', reject: 'rejected', cancel: 'cancelled' }[decision];
      await tx.query(sql`
        UPDATE acquisition.request
           SET status = ${status}, year = coalesce(${year}, year), note = coalesce(${note}, note), decided_by = ${actor}, decided_at = now()
         WHERE id = ${id}`);
      await audit(tx, actor, `acquisition.request.${decision}`, `request:${id}`, { note });
      return { id, status };
    });
  }

  /** Khoá dòng ngân sách nên hai người cùng duyệt của một khoa xếp hàng, người sau thấy cam kết của người trước. */
  private async withinBudget(tx: Tx, request: Request, year: number): Promise<void> {
    const [budget] = await tx.query(sql`
      SELECT 1 FROM acquisition.budget WHERE unit_code = ${request.unitCode} AND year = ${year} FOR UPDATE`);
    if (!budget) throw refuse('no_budget', `Khoa này chưa có ngân sách năm ${year}. Hãy khai ngân sách trước khi duyệt.`);
    const spend = (await spendByUnit(tx, year)).find(({ unitCode }) => unitCode === request.unitCode)!;
    const left = spend.budget! - spend.committed - spend.spent;
    const cost = request.quantity * request.unitPrice;
    if (cost > left) throw refuse('over_budget', `Vượt ngân sách: cần ${money(cost)}, khoa còn ${money(left)}.`, { left });
  }

  async order(body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const vendor = text(errors, body, 'vendor', 200, 'Hãy nhập nhà cung cấp');
    const note = text(errors, body, 'note', 500);
    const ids = body.requestIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id))) {
      errors.requestIds = 'Hãy chọn đề nghị đã duyệt';
    }
    check(errors);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO acquisition.purchase_order (vendor, note, created_by) VALUES (${vendor}, ${note}, ${actor}) RETURNING id`);
      const wanted = [...new Set(ids as string[])];
      const moved = await tx.query(sql`
        UPDATE acquisition.request SET status = 'ordered', order_id = ${row!.id}
         WHERE id = ANY (${wanted}::uuid[]) AND status = 'approved' RETURNING id`);
      // Có mục không còn ở trạng thái đã duyệt: huỷ cả đơn, không đặt thiếu trong im lặng.
      if (moved.length !== wanted.length) throw refuse('wrong_status', 'Có đề nghị không còn chờ đặt. Tải lại trang để xem.');
      await audit(tx, actor, 'acquisition.order.create', `order:${row!.id}`, { vendor, requests: wanted });
      return { id: row!.id };
    });
  }

  async receive(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const quantity = integer(errors, body, 'quantity', 1, 1000, 'Số bản từ 1 đến 1000');
    const unitPrice = integer(errors, body, 'unitPrice', 0, 1e9, 'Đơn giá là số đồng nguyên, không âm');
    const key = text(errors, body, 'requestKey', 128);
    check(errors);
    return this.db.transaction(async (tx) => {
      const request = await this.lock(tx, id);
      if (key) {
        const [seen] = await tx.query<{ requestId: string; quantity: number; unitPrice: number }>(sql`
          SELECT request_id AS "requestId", quantity, unit_price::float8 AS "unitPrice" FROM acquisition.receipt WHERE request_key = ${key}`);
        if (seen) {
          if (seen.requestId !== id || seen.quantity !== quantity || seen.unitPrice !== unitPrice) {
            throw refuse('idempotency_mismatch', 'Khoá idempotency này đã dùng cho một đợt nhận khác');
          }
          return { id, status: request.status, instanceId: request.instanceId };
        }
      }
      if (request.status !== 'ordered') throw refuse('wrong_status', 'Chỉ nhận được đề nghị đã đặt hàng.');
      const [{ got }] = await tx.query<{ got: number }>(sql`
        SELECT coalesce(sum(quantity), 0)::int AS got FROM acquisition.receipt WHERE request_id = ${id}`) as [{ got: number }];
      if (got + quantity > request.quantity) throw invalid({ quantity: `Chỉ còn ${request.quantity - got} bản chưa nhận` });
      await tx.query(sql`
        INSERT INTO acquisition.receipt (request_id, quantity, unit_price, request_key, received_by)
        VALUES (${id}, ${quantity}, ${unitPrice}, ${key}, ${actor})`);
      const instanceId = request.instanceId ?? (await createDraft(tx, request, actor));
      const status = got + quantity === request.quantity ? 'received' : 'ordered';
      await tx.query(sql`UPDATE acquisition.request SET status = ${status}, instance_id = ${instanceId} WHERE id = ${id}`);
      await emit(tx, 'vn.edu.unilib.order.received.v1', `orders/${request.orderId}`, {
        orderId: request.orderId!, requestId: id, unitCode: request.unitCode, quantity, amount: quantity * unitPrice, instanceId,
      });
      await audit(tx, actor, 'acquisition.request.receive', `request:${id}`, { quantity, unitPrice });
      return { id, status, instanceId };
    });
  }
}
