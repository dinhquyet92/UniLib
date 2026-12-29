import { NotFoundException } from '@nestjs/common';
import type { SerialEvents } from '@unilib/contracts/events/serial';
import type { Principal } from '../../auth/public.js';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { audit } from '../catalog/public.js';
import { changeLoanType, createItem, itemsAway, validBarcode, withdrawItems } from '../catalog/public/item.js';
import { emitter } from '../events/public/emit.js';
import { FEATURE, mustCover, refuse, scopeOf } from './common.js';
import { actorOf, cell, check, date, type Errors, invalid, isDate, oneOf, optionalInt, type Raw, text, todayVn, uuid, UUID } from './input.js';
import { SerialDesk } from './serials.js';

const emit = emitter<SerialEvents>();
const REASONS = ['never_received', 'sold_out', 'damaged', 'lost'] as const;
const CHANNELS = ['file', 'email_manual', 'phone'] as const;
/** Mỗi lượt việc nền xử lý tối đa chừng này số; còn thì lượt sau. */
const BATCH = 1000;

interface IssueRow extends Record<string, unknown> {
  readonly id: string;
  readonly subscriptionId: string;
  readonly seq: number;
  readonly label: string;
  readonly status: string;
  readonly receiveKey: string | null;
  readonly itemId: string | null;
  readonly libraryId: string;
  readonly instanceId: string;
  readonly medium: string;
  readonly createItem: boolean;
  readonly barcodePrefix: string | null;
  readonly callNumber: string | null;
  readonly loanType: 'standard' | 'short' | 'reference';
  readonly vendorId: string | null;
  readonly maxClaims: number;
}

const sqlState = (error: unknown) => (typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: string }).code : undefined);

/** Nhận số, số thiếu, đòi số, đóng tập và các việc nền (docs/dac-ta/serials-bo-sung.md, mục 3.2, 3.3 và 7). */
export class Serials extends SerialDesk {
  private async issue(tx: Tx, id: string, user: Principal | null): Promise<IssueRow> {
    const [row] = await tx.query<IssueRow>(sql`
      SELECT i.id, i.subscription_id AS "subscriptionId", i.seq, i.label, i.status, i.receive_key AS "receiveKey", i.item_id AS "itemId",
             s.library_id AS "libraryId", s.instance_id AS "instanceId", s.medium, s.create_item AS "createItem",
             s.barcode_prefix AS "barcodePrefix", s.call_number AS "callNumber", s.loan_type AS "loanType", s.vendor_id AS "vendorId",
             s.max_claims AS "maxClaims"
        FROM serial.issue i JOIN serial.subscription s ON (s.tenant_id, s.id) = (i.tenant_id, i.subscription_id)
       WHERE i.id = ${id}`);
    if (!row) throw new NotFoundException();
    if (user) mustCover(user, row.libraryId);
    return row;
  }

  private async replay(tx: Tx, id: string) {
    const [row] = await tx.query<{ id: string; status: string; itemId: string | null; barcode: string | null; label: string }>(sql`
      SELECT i.id, i.status, i.item_id AS "itemId", it.barcode, i.label
        FROM serial.issue i LEFT JOIN catalog.item it ON (it.tenant_id, it.id) = (i.tenant_id, i.item_id) WHERE i.id = ${id}`);
    return row!;
  }

  /**
   * Nhận một số: chờ nhận, chậm, đã đòi hay thiếu thành đã nhận, kèm bản in nếu đăng ký cần. Một câu UPDATE theo trạng thái cũ nên
   * hai người cùng nhận thì một người thấy `wrong_status`. Cùng `requestKey` gửi lại thì trả kết quả cũ, không nhận hai lần.
   * Mã vạch trùng thì cả việc nhận bị hoàn tác.
   */
  async receive(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const today = todayVn();
    const receivedOn = date(errors, body, 'receivedOn') ?? today;
    if (receivedOn > today) errors.receivedOn = 'Ngày nhận không ở tương lai';
    const barcode = text(errors, body, 'barcode', 64);
    if (barcode && !validBarcode(barcode)) errors.barcode = 'Mã vạch không được có dấu cách, tối đa 64 ký tự';
    const key = text(errors, body, 'requestKey', 128);
    const note = text(errors, body, 'note', 500);
    check(errors);
    return this.db.transaction(async (tx) => {
      const issue = await this.issue(tx, id, user);
      if (key) {
        const [seen] = await tx.query<{ id: string }>(sql`SELECT id FROM serial.issue WHERE receive_key = ${key}`);
        if (seen) {
          if (seen.id !== id) throw refuse('idempotency_mismatch', 'Khoá idempotency này đã dùng cho một số khác');
          return this.replay(tx, id);
        }
      }
      let moved: { id: string }[];
      try {
        moved = await tx.query<{ id: string }>(sql`
          UPDATE serial.issue SET status = 'arrived', received_on = ${receivedOn}, receive_key = ${key}, note = coalesce(${note}, note)
           WHERE id = ${id} AND status IN ('expected','late','claimed','missing') RETURNING id`);
      } catch (error) {
        if (sqlState(error) === '23505') throw refuse('idempotency_mismatch', 'Khoá idempotency này đã dùng cho một số khác');
        throw error;
      }
      if (!moved.length) {
        // Hai lần gửi cùng khoá đến cùng lúc: lần sau chờ lần trước rồi thấy số đã nhận bằng chính khoá của mình.
        const [now] = await tx.query<{ receiveKey: string | null }>(sql`SELECT receive_key AS "receiveKey" FROM serial.issue WHERE id = ${id}`);
        if (key && now?.receiveKey === key) return this.replay(tx, id);
        throw refuse('wrong_status', 'Số này đã được xử lý. Tải lại trang để xem.');
      }
      if (issue.medium !== 'electronic' && issue.createItem) {
        const code = barcode ?? (issue.barcodePrefix ? `${issue.barcodePrefix}-${issue.seq}` : null);
        if (!code) throw invalid({ barcode: 'Hãy nhập mã vạch (đăng ký này chưa có tiền tố mã vạch)' });
        const item = await createItem(tx, { instanceId: issue.instanceId, libraryId: issue.libraryId, barcode: code, callNumber: issue.callNumber, loanType: issue.loanType }, actor);
        await tx.query(sql`UPDATE serial.issue SET item_id = ${item.id} WHERE id = ${id}`);
      }
      await emit(tx, 'vn.edu.unilib.serial.issue_arrived.v1', `serials/${issue.subscriptionId}`, { subscriptionId: issue.subscriptionId, issueId: id, receivedOn });
      await audit(tx, actor, 'serial.issue.receive', `issue:${id}`, { subscriptionId: issue.subscriptionId, receivedOn });
      return this.replay(tx, id);
    });
  }

  /** Đánh dấu thiếu (chậm hay đã đòi) hoặc không phát hành (chờ nhận hay chậm). */
  async mark(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const to = oneOf(errors, body, 'to', ['missing', 'unavailable'] as const);
    const reason = to === 'missing' ? oneOf(errors, body, 'reason', REASONS) : null;
    const note = text(errors, body, 'note', 500, to === 'unavailable' ? 'Hãy ghi lý do không phát hành' : undefined);
    check(errors);
    return this.db.transaction(async (tx) => {
      const issue = await this.issue(tx, id, user);
      const from = to === 'missing' ? ['late', 'claimed'] : ['expected', 'late'];
      const [moved] = await tx.query(sql`
        UPDATE serial.issue SET status = ${to}, missing_reason = ${reason}, note = coalesce(${note}, note)
         WHERE id = ${id} AND status = ANY (${from}::text[]) RETURNING id`);
      if (!moved) throw refuse('wrong_status', 'Số này đã được xử lý. Tải lại trang để xem.');
      if (issue.status === 'claimed') {
        await tx.query(sql`
          UPDATE serial.claim SET replied_at = now(), reply_note = coalesce(${note}, reply_note)
           WHERE id = (SELECT id FROM serial.claim WHERE issue_id = ${id} ORDER BY sent_at DESC, id DESC LIMIT 1)`);
      }
      await audit(tx, actor, `serial.issue.${to}`, `issue:${id}`, { reason, from: issue.status });
      return { id, status: to };
    });
  }

  /** Ghi một lần đòi: chậm thành đã đòi, đếm thêm một lần. Quá `max_claims` thì không đòi nữa. */
  async claim(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const channel = oneOf(errors, body, 'channel', CHANNELS, 'file');
    check(errors);
    return this.db.transaction(async (tx) => {
      const issue = await this.issue(tx, id, user);
      const [moved] = await tx.query<{ claimCount: number }>(sql`
        UPDATE serial.issue SET status = 'claimed', claim_count = claim_count + 1
         WHERE id = ${id} AND status = 'late' AND claim_count < ${issue.maxClaims} RETURNING claim_count AS "claimCount"`);
      if (!moved) {
        const [now] = await tx.query<{ status: string }>(sql`SELECT status FROM serial.issue WHERE id = ${id}`);
        if (now?.status === 'late') throw refuse('max_claims', `Đã đòi đủ ${issue.maxClaims} lần. Hãy xác nhận số này thiếu.`);
        throw refuse('wrong_status', 'Số này đã được xử lý. Tải lại trang để xem.');
      }
      await tx.query(sql`INSERT INTO serial.claim (issue_id, vendor_id, sent_by, channel) VALUES (${id}, ${issue.vendorId}, ${actor}, ${channel})`);
      await audit(tx, actor, 'serial.issue.claim', `issue:${id}`, { channel, claimCount: moved.claimCount });
      return { id, status: 'claimed', claimCount: moved.claimCount };
    });
  }

  /** Số chậm và số đã đòi, gom theo nhà cung cấp; `ids` giới hạn trong các số đã chọn. */
  async claims(user: Principal, filters: { vendor?: string; ids?: string }) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, claims: [] };
    const scope = scopeOf(user);
    const vendor = filters.vendor && UUID.test(filters.vendor) ? filters.vendor.toLowerCase() : null;
    const ids = (filters.ids ?? '').split(',').filter((id) => UUID.test(id));
    return this.db.transaction(async (tx) => ({
      enabled,
      claims: await tx.query<{ id: string }>(sql`
        SELECT i.id, i.label, i.status, i.expected_on::text AS "expectedOn", i.claim_count AS "claimCount", s.id AS "subscriptionId",
               s.max_claims AS "maxClaims", s.library_id AS "libraryId", n.title,
               (SELECT x.value FROM catalog.identifier x WHERE (x.tenant_id, x.instance_id) = (n.tenant_id, n.id) AND x.scheme = 'issn' ORDER BY x.value LIMIT 1) AS issn,
               v.id AS "vendorId", v.code AS "vendorCode", v.name AS "vendorName",
               (SELECT max(c.sent_at) FROM serial.claim c WHERE (c.tenant_id, c.issue_id) = (i.tenant_id, i.id)) AS "lastClaimAt"
          FROM serial.issue i
          JOIN serial.subscription s ON (s.tenant_id, s.id) = (i.tenant_id, i.subscription_id)
          JOIN catalog.instance n ON (n.tenant_id, n.id) = (s.tenant_id, s.instance_id)
          LEFT JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (s.tenant_id, s.vendor_id)
         WHERE i.status IN ('late','claimed')
           AND (${scope === null}::boolean OR s.library_id = ANY (${scope ?? []}::uuid[]))
           AND (${vendor}::uuid IS NULL OR s.vendor_id = ${vendor})
           AND (${ids.length === 0}::boolean OR i.id = ANY (${ids}::uuid[]))
         ORDER BY v.name NULLS LAST, n.title, i.expected_on, i.seq LIMIT 2000`),
    }));
  }

  /** Dạng CSV cho thủ thư gửi nhà cung cấp. */
  async claimsCsv(user: Principal, filters: { vendor?: string; ids?: string }): Promise<string> {
    const { claims } = await this.claims(user, filters);
    const header = ['Mã nhà cung cấp', 'Nhà cung cấp', 'Nhan đề', 'ISSN', 'Số', 'Ngày dự kiến', 'Trạng thái', 'Số lần đã đòi'];
    const lines = (claims as unknown as Record<string, string | number | null>[]).map((c) => [
      c.vendorCode, c.vendorName, c.title, c.issn, c.label, c.expectedOn, c.status === 'claimed' ? 'Đã đòi' : 'Chậm', c.claimCount,
    ].map((value) => cell(value ?? '')).join(','));
    return `\uFEFF${[header.map((value) => cell(value)).join(','), ...lines].join('\r\n')}\r\n`;
  }

  // ---- Đóng tập ----

  async bindings(id: string, user: Principal) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, bindings: [] };
    return this.db.transaction(async (tx) => {
      await this.subscription(tx, id, user);
      return {
        enabled,
        bindings: await tx.query(sql`
          SELECT b.id, b.volume_label AS "volumeLabel", b.status, b.vendor_id AS "vendorId", b.sent_on::text AS "sentOn",
                 b.returned_on::text AS "returnedOn", b.cost::float8 AS cost, b.item_id AS "itemId",
                 (SELECT count(*)::int FROM serial.issue x WHERE (x.tenant_id, x.binding_id) = (b.tenant_id, b.id)) AS issues
            FROM serial.binding b WHERE b.subscription_id = ${id} ORDER BY b.volume_label, b.id LIMIT 200`),
      };
    });
  }

  async openBinding(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const volumeLabel = text(errors, body, 'volumeLabel', 100, 'Hãy đặt tên tập, ví dụ v.12');
    const vendorId = uuid(errors, body, 'vendorId');
    check(errors);
    return this.db.transaction(async (tx) => {
      await this.subscription(tx, id, user);
      if (vendorId) {
        const [vendor] = await tx.query(sql`SELECT 1 FROM acquisition.vendor WHERE id = ${vendorId} AND active`);
        if (!vendor) throw invalid({ vendorId: 'Nhà cung cấp không còn dùng được' });
      }
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO serial.binding (subscription_id, volume_label, vendor_id) VALUES (${id}, ${volumeLabel}, ${vendorId}) RETURNING id`);
      await audit(tx, actor, 'serial.binding.open', `binding:${row!.id}`, { subscriptionId: id, volumeLabel });
      return { id: row!.id };
    });
  }

  private issueIds(errors: Errors, body: Raw): string[] {
    const ids = body.issueIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every((x) => typeof x === 'string' && UUID.test(x))) {
      errors.issueIds = 'Hãy chọn các số đã nhận để đóng tập';
      return [];
    }
    return [...new Set((ids as string[]).map((x) => x.toLowerCase()))];
  }

  /** Số bản in của các số này đang có người mượn, giữ chỗ hay chuyển kho thì chưa đóng tập được. */
  private async assertNotAway(tx: Tx, issueIds: readonly string[]): Promise<void> {
    const items = await tx.query<{ id: string; label: string }>(sql`SELECT item_id AS id, label FROM serial.issue WHERE id = ANY (${issueIds}::uuid[]) AND item_id IS NOT NULL`);
    const away = new Set(await itemsAway(tx, items.map(({ id }) => id)));
    const busy = items.filter(({ id }) => away.has(id)).map(({ label }) => label);
    if (busy.length) throw refuse('item_away', `Bản in đang có người mượn hoặc đang giữ chỗ: ${busy.slice(0, 5).join(', ')}. Chờ trả về rồi đóng tập.`);
  }

  /** Gửi tập đi đóng. Chưa gắn số vào tập: các số chỉ thành "đã đóng tập" khi tập về (`return`), nên danh sách số truyền lại ở đó. */
  async sendBinding(id: string, bindingId: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const sentOn = date(errors, body, 'sentOn') ?? todayVn();
    const vendorId = uuid(errors, body, 'vendorId');
    const issueIds = this.issueIds(errors, body);
    check(errors);
    return this.db.transaction(async (tx) => {
      await this.subscription(tx, id, user);
      const [moved] = await tx.query(sql`
        UPDATE serial.binding SET status = 'out', sent_on = ${sentOn}, vendor_id = coalesce(${vendorId}, vendor_id)
         WHERE id = ${bindingId} AND subscription_id = ${id} AND status = 'collecting' RETURNING id`);
      if (!moved) throw refuse('wrong_status', 'Tập này đã gửi đi hoặc không còn. Tải lại trang để xem.');
      const ok = await tx.query(sql`SELECT id FROM serial.issue WHERE id = ANY (${issueIds}::uuid[]) AND subscription_id = ${id} AND status = 'arrived'`);
      if (ok.length !== issueIds.length) throw refuse('wrong_status', 'Có số chưa nhận hoặc đã đóng tập. Tải lại trang để xem.');
      await this.assertNotAway(tx, issueIds);
      await audit(tx, actor, 'serial.binding.send', `binding:${bindingId}`, { subscriptionId: id, sentOn, issues: issueIds });
      return { id: bindingId, status: 'out' };
    });
  }

  /** Nhận tập về: các số thành "đã đóng tập", tạo bản in của tập, rút bản in từng số. */
  async returnBinding(id: string, bindingId: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const returnedOn = date(errors, body, 'returnedOn') ?? todayVn();
    const cost = optionalInt(errors, body, 'cost', 0, 1e12, 'Chi phí là số đồng nguyên, không âm');
    const barcode = text(errors, body, 'barcode', 64);
    if (barcode && !validBarcode(barcode)) errors.barcode = 'Mã vạch không được có dấu cách, tối đa 64 ký tự';
    const issueIds = this.issueIds(errors, body);
    check(errors);
    if (!isDate(returnedOn)) throw invalid({ returnedOn: 'Ngày không đúng' });
    return this.db.transaction(async (tx) => {
      const subscription = await this.subscription(tx, id, user);
      const [binding] = await tx.query<{ volumeLabel: string }>(sql`
        UPDATE serial.binding SET status = 'bound', returned_on = ${returnedOn}, cost = ${cost}
         WHERE id = ${bindingId} AND subscription_id = ${id} AND status = 'out' RETURNING volume_label AS "volumeLabel"`);
      if (!binding) throw refuse('wrong_status', 'Tập này chưa gửi đi hoặc đã về. Tải lại trang để xem.');
      await this.assertNotAway(tx, issueIds);
      const bound = await tx.query<{ itemId: string | null }>(sql`
        UPDATE serial.issue SET status = 'bound', binding_id = ${bindingId}
         WHERE id = ANY (${issueIds}::uuid[]) AND subscription_id = ${id} AND status = 'arrived' RETURNING item_id AS "itemId"`);
      if (bound.length !== issueIds.length) throw refuse('wrong_status', 'Có số chưa nhận hoặc đã đóng tập. Tải lại trang để xem.');
      let itemId: string | null = null;
      if (subscription.medium !== 'electronic' && subscription.createItem) {
        const prefix = subscription.barcodePrefix as string | null;
        const code = barcode ?? (prefix ? `${prefix}-${binding.volumeLabel.replace(/\s+/g, '')}` : null);
        if (!code) throw invalid({ barcode: 'Hãy nhập mã vạch của tập (đăng ký này chưa có tiền tố mã vạch)' });
        if (!validBarcode(code)) throw invalid({ barcode: 'Mã vạch không được có dấu cách, tối đa 64 ký tự' });
        itemId = (await createItem(tx, {
          instanceId: subscription.instanceId, libraryId: subscription.libraryId, barcode: code,
          callNumber: subscription.callNumber as string | null, loanType: subscription.loanType as 'standard' | 'short' | 'reference',
        }, actor)).id;
        await tx.query(sql`UPDATE serial.binding SET item_id = ${itemId} WHERE id = ${bindingId}`);
      }
      const withdrawn = await withdrawItems(tx, bound.flatMap(({ itemId: item }) => (item ? [item] : [])), actor);
      await audit(tx, actor, 'serial.binding.return', `binding:${bindingId}`, { subscriptionId: id, issues: issueIds, itemId, withdrawn });
      return { id: bindingId, status: 'bound', itemId, withdrawn };
    });
  }

  // ---- Việc nền ----

  /**
   * Đánh dấu "chậm" các số quá ngày dự kiến cộng thời gian chờ, rồi phát sự kiện đúng một lần cho mỗi số. Một câu UPDATE đánh dấu
   * rồi mới phát, và `SKIP LOCKED`, nên hai worker chạy cùng lúc không phát hai lần. Số đã đòi mà nhà cung cấp chưa trả lời sau
   * `claim_after_days` quay lại "chậm", hoặc thành "thiếu" nếu đã đòi đủ lần. Việc nền này không phát sự kiện cho hai chuyển đó.
   */
  @BackgroundJob({ name: 'Đánh dấu số tạp chí chậm', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async markLate(): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    let total = 0;
    for (;;) {
      const late = await this.db.transaction(async (tx) => {
        const rows = await tx.query<{ id: string; subscriptionId: string; expectedOn: string; daysLate: number }>(sql`
          WITH due AS (
            SELECT i.id FROM serial.issue i JOIN serial.subscription s ON (s.tenant_id, s.id) = (i.tenant_id, i.subscription_id)
             WHERE i.status = 'expected' AND s.status = 'active'
               AND i.expected_on + s.grace_days < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
             ORDER BY i.expected_on, i.id LIMIT ${BATCH} FOR UPDATE OF i SKIP LOCKED)
          UPDATE serial.issue i SET status = 'late' FROM due
           WHERE i.id = due.id AND i.status = 'expected'
          RETURNING i.id, i.subscription_id AS "subscriptionId", i.expected_on::text AS "expectedOn",
                    ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - i.expected_on) AS "daysLate"`);
        for (const row of rows) {
          await emit(tx, 'vn.edu.unilib.serial.issue_late.v1', `serials/${row.subscriptionId}`, {
            subscriptionId: row.subscriptionId, issueId: row.id, expectedOn: row.expectedOn, daysLate: row.daysLate,
          });
        }
        if (rows.length) await audit(tx, null, 'serial.issue.late', 'serials', { issues: rows.map(({ id }) => id) });
        return rows.length;
      });
      total += late;
      if (late < BATCH) break;
    }
    await this.db.transaction(async (tx) => {
      const back = await tx.query<{ id: string }>(sql`
        UPDATE serial.issue i SET status = CASE WHEN i.claim_count >= s.max_claims THEN 'missing' ELSE 'late' END,
               missing_reason = CASE WHEN i.claim_count >= s.max_claims THEN 'never_received' END
          FROM serial.subscription s
         WHERE (s.tenant_id, s.id) = (i.tenant_id, i.subscription_id) AND i.status = 'claimed'
           AND coalesce((SELECT max(c.sent_at) FROM serial.claim c WHERE (c.tenant_id, c.issue_id) = (i.tenant_id, i.id)), now())
               + make_interval(days => s.claim_after_days) < now()
        RETURNING i.id`);
      if (back.length) await audit(tx, null, 'serial.issue.claim_expired', 'serials', { issues: back.map(({ id }) => id) });
    });
    return total;
  }

  /** Việc nền: kéo dài dự báo cho đăng ký đang hoạt động. */
  @BackgroundJob({ name: 'Kéo dài dự báo số tạp chí', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async extend(): Promise<number> {
    return this.extendForecasts();
  }

  /** Việc nền: số cũ của đăng ký có `loan_after_days` thì bản in đổi từ đọc tại chỗ sang mượn được. Mặc định tắt (cột trống). */
  @BackgroundJob({ name: 'Cho mượn số tạp chí cũ', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async openOldIssues(): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    return this.db.transaction(async (tx) => {
      const due = await tx.query<{ itemId: string; subscriptionId: string }>(sql`
        SELECT i.item_id AS "itemId", i.subscription_id AS "subscriptionId"
          FROM serial.issue i JOIN serial.subscription s ON (s.tenant_id, s.id) = (i.tenant_id, i.subscription_id)
          JOIN catalog.item it ON (it.tenant_id, it.id) = (i.tenant_id, i.item_id)
         WHERE s.loan_after_days IS NOT NULL AND s.loan_type = 'reference' AND i.status IN ('arrived','bound')
           AND it.loan_type = 'reference' AND it.condition = 'normal'
           AND i.received_on + s.loan_after_days <= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
         ORDER BY i.received_on, i.id LIMIT ${BATCH}`);
      const changed = await changeLoanType(tx, due.map(({ itemId }) => itemId), 'reference', 'standard');
      if (changed) await audit(tx, null, 'serial.item.loan_after_days', 'serials', { items: changed, subscriptions: [...new Set(due.map(({ subscriptionId }) => subscriptionId))] });
      return changed;
    });
  }
}

