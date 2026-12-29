import { NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';
import { FEATURE, mustCover, refuse, requireOn, ROLE, scopeOf } from './common.js';
import { addDays, type Pattern, predictUntil, preview } from './forecast.js';
import { type Holdings, holdings, type HoldingIssue, marcHoldings } from './holdings.js';
import { actorOf, check, date, type Errors, int, invalid, optionalInt, oneOf, type Raw, text, todayVn, uuid } from './input.js';

/** Số số dự kiến tối đa một lần sinh. */
export const MAX_FORECAST = 500;
const HORIZON_DAYS = 365;

interface SubscriptionRow extends Record<string, unknown> {
  readonly id: string;
  readonly instanceId: string;
  readonly libraryId: string;
  readonly status: string;
  readonly endsOn: string | null;
}




const MEDIA = ['print', 'electronic', 'both'] as const;
const LOANS = ['standard', 'short', 'reference'] as const;
const UNITS = ['day', 'week', 'month', 'quarter', 'year'] as const;

/** Đăng ký tạp chí, chu kỳ, dự báo số, danh sách số, holdings (docs/dac-ta/serials-bo-sung.md, mục 3.2 và 3.6). */
export class SerialDesk {
  constructor(
    protected readonly db: Database,
    protected readonly features: Features,
  ) {}

  protected requireOn() {
    return requireOn(this.features);
  }

  /** Đăng ký cùng chu kỳ; 404 nếu không có (hoặc thuộc trường khác), 403 nếu ở cơ sở người dùng không phụ trách. */
  protected async subscription(tx: Tx, id: string, user: Principal | null, lock = false): Promise<SubscriptionRow> {
    const [row] = await tx.query<SubscriptionRow>(lock
      ? sql`SELECT s.id, s.instance_id AS "instanceId", s.vendor_id AS "vendorId", s.library_id AS "libraryId", s.medium, s.status, s.starts_on::text AS "startsOn", s.ends_on::text AS "endsOn", s.call_number AS "callNumber", s.loan_type AS "loanType", s.loan_after_days AS "loanAfterDays", s.create_item AS "createItem", s.barcode_prefix AS "barcodePrefix", s.grace_days AS "graceDays", s.claim_after_days AS "claimAfterDays", s.max_claims AS "maxClaims", s.url, s.price::float8 AS price FROM serial.subscription s WHERE s.id = ${id} FOR UPDATE`
      : sql`SELECT s.id, s.instance_id AS "instanceId", s.vendor_id AS "vendorId", s.library_id AS "libraryId", s.medium, s.status, s.starts_on::text AS "startsOn", s.ends_on::text AS "endsOn", s.call_number AS "callNumber", s.loan_type AS "loanType", s.loan_after_days AS "loanAfterDays", s.create_item AS "createItem", s.barcode_prefix AS "barcodePrefix", s.grace_days AS "graceDays", s.claim_after_days AS "claimAfterDays", s.max_claims AS "maxClaims", s.url, s.price::float8 AS price FROM serial.subscription s WHERE s.id = ${id}`);
    if (!row) throw new NotFoundException();
    if (user) mustCover(user, row.libraryId);
    return row;
  }

  async vendors() {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, vendors: [], libraries: [] };
    return this.db.transaction(async (tx) => ({
      enabled,
      vendors: await tx.query(sql`SELECT id, code, name FROM acquisition.vendor WHERE active ORDER BY name, id`),
      libraries: await tx.query(sql`SELECT id, code, name FROM iam.library ORDER BY code`),
    }));
  }

  /** Tìm biểu ghi tạp chí để lập đăng ký: theo nhan đề hoặc ISSN. Không cần quyền biên mục. */
  async journals(q: string) {
    const enabled = await this.features.isOn(FEATURE);
    const term = q.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 100);
    if (!enabled || !term) return { enabled, journals: [] };
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const issn = term.replace(/[-\s]/g, '').toUpperCase();
    return this.db.transaction(async (tx) => ({
      enabled,
      journals: await tx.query(sql`
        SELECT i.id, i.title, i.visibility,
               (SELECT x.value FROM catalog.identifier x WHERE (x.tenant_id, x.instance_id) = (i.tenant_id, i.id) AND x.scheme = 'issn' ORDER BY x.value LIMIT 1) AS issn
          FROM catalog.instance i
         WHERE i.kind = 'journal' AND i.visibility <> 'withdrawn'
           AND (i.title ILIKE ${like} OR EXISTS (SELECT FROM catalog.identifier x WHERE (x.tenant_id, x.instance_id) = (i.tenant_id, i.id) AND x.scheme = 'issn' AND x.value = ${issn}))
         ORDER BY i.title, i.id LIMIT 20`),
    }));
  }

  async list(user: Principal, filters: { status?: string; vendor?: string; late?: string }) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, libraries: [], subscriptions: [], lateTotal: 0 };
    const scope = scopeOf(user);
    const status = ['active', 'paused', 'cancelled', 'expired'].includes(filters.status ?? '') ? filters.status! : null;
    const vendor = filters.vendor && /^[0-9a-f-]{36}$/i.test(filters.vendor) ? filters.vendor : null;
    const onlyLate = filters.late === '1';
    return this.db.transaction(async (tx) => {
      const libraries = await tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`SELECT id, code, name FROM iam.library ORDER BY code`);
      const subscriptions = await tx.query(sql`
        SELECT s.id, s.instance_id AS "instanceId", s.vendor_id AS "vendorId", s.library_id AS "libraryId", s.medium, s.status, s.starts_on::text AS "startsOn", s.ends_on::text AS "endsOn", s.call_number AS "callNumber", s.loan_type AS "loanType", s.loan_after_days AS "loanAfterDays", s.create_item AS "createItem", s.barcode_prefix AS "barcodePrefix", s.grace_days AS "graceDays", s.claim_after_days AS "claimAfterDays", s.max_claims AS "maxClaims", s.url, s.price::float8 AS price, i.title, v.name AS "vendorName",
               (SELECT x.value FROM catalog.identifier x WHERE (x.tenant_id, x.instance_id) = (s.tenant_id, s.instance_id) AND x.scheme = 'issn' ORDER BY x.value LIMIT 1) AS issn,
               EXISTS (SELECT FROM serial.pattern p WHERE (p.tenant_id, p.subscription_id) = (s.tenant_id, s.id)) AS "hasPattern",
               (SELECT x.label FROM serial.issue x WHERE (x.tenant_id, x.subscription_id) = (s.tenant_id, s.id) AND x.status IN ('expected','late') ORDER BY x.expected_on, x.seq LIMIT 1) AS "nextLabel",
               (SELECT x.expected_on::text FROM serial.issue x WHERE (x.tenant_id, x.subscription_id) = (s.tenant_id, s.id) AND x.status IN ('expected','late') ORDER BY x.expected_on, x.seq LIMIT 1) AS "nextExpectedOn",
               (SELECT count(*)::int FROM serial.issue x WHERE (x.tenant_id, x.subscription_id) = (s.tenant_id, s.id) AND x.status IN ('late','claimed')) AS "lateCount"
          FROM serial.subscription s
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id)
          LEFT JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (s.tenant_id, s.vendor_id)
         WHERE (${scope === null}::boolean OR s.library_id = ANY (${scope ?? []}::uuid[]))
           AND (${status}::text IS NULL OR s.status = ${status})
           AND (${vendor}::uuid IS NULL OR s.vendor_id = ${vendor})
           AND (NOT ${onlyLate}::boolean OR EXISTS (SELECT FROM serial.issue x WHERE (x.tenant_id, x.subscription_id) = (s.tenant_id, s.id) AND x.status IN ('late','claimed')))
         ORDER BY i.title, s.id LIMIT 500`);
      const lateTotal = subscriptions.reduce((sum, row) => sum + Number(row.lateCount), 0);
      return { enabled, libraries, subscriptions, lateTotal };
    });
  }

  async one(id: string, user: Principal) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled };
    return this.db.transaction(async (tx) => {
      const subscription = await this.subscription(tx, id, user);
      const [extra] = await tx.query(sql`
        SELECT i.title, v.name AS "vendorName",
               (SELECT x.value FROM catalog.identifier x WHERE (x.tenant_id, x.instance_id) = (i.tenant_id, i.id) AND x.scheme = 'issn' ORDER BY x.value LIMIT 1) AS issn
          FROM catalog.instance i LEFT JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (i.tenant_id, ${subscription.vendorId as string | null}::uuid)
         WHERE i.id = ${subscription.instanceId}`);
      const [pattern] = await tx.query<Pattern & Record<string, unknown>>(sql`SELECT freq_unit AS "freqUnit", issues_per_unit AS "issuesPerUnit", units_per_issue AS "unitsPerIssue", enum1_caption AS "enum1Caption", enum2_caption AS "enum2Caption", enum2_per_enum1 AS "enum2PerEnum1", chron_caption AS "chronCaption", skip_months AS "skipMonths", first_expected::text AS "firstExpected", first_enum1 AS "firstEnum1", first_enum2 AS "firstEnum2", lead_days AS "leadDays" FROM serial.pattern WHERE subscription_id = ${id}`);
      const counts = await tx.query<{ status: string; n: number }>(sql`SELECT status, count(*)::int AS n FROM serial.issue WHERE subscription_id = ${id} GROUP BY status`);
      return {
        enabled, subscription: { ...subscription, ...extra }, pattern: pattern ?? null,
        counts: Object.fromEntries(counts.map(({ status, n }) => [status, n])),
        preview: pattern ? preview(pattern) : [],
      };
    });
  }

  /** Các trường chung của đăng ký khi tạo và sửa. */
  private fields(body: Raw, errors: Errors) {
    return {
      vendorId: uuid(errors, body, 'vendorId'),
      libraryId: uuid(errors, body, 'libraryId', 'Hãy chọn cơ sở nhận số'),
      medium: oneOf(errors, body, 'medium', MEDIA, 'print'),
      startsOn: date(errors, body, 'startsOn', 'Hãy nhập ngày bắt đầu'),
      endsOn: date(errors, body, 'endsOn'),
      callNumber: text(errors, body, 'callNumber', 100),
      loanType: oneOf(errors, body, 'loanType', LOANS, 'reference'),
      loanAfterDays: optionalInt(errors, body, 'loanAfterDays', 1, 3650, 'Số ngày từ 1 đến 3650'),
      createItem: typeof body.createItem === 'boolean' ? body.createItem : true,
      barcodePrefix: ((prefix) => {
        if (prefix !== null && !/^[A-Za-z0-9._-]{1,20}$/.test(prefix)) errors.barcodePrefix = 'Chỉ gồm chữ, số, dấu chấm, gạch ngang và gạch dưới, tối đa 20 ký tự';
        return prefix;
      })(text(errors, body, 'barcodePrefix', 20)),
      graceDays: int(errors, body, 'graceDays', 0, 365, 'Số ngày từ 0 đến 365', 7),
      claimAfterDays: int(errors, body, 'claimAfterDays', 1, 365, 'Số ngày từ 1 đến 365', 21),
      maxClaims: int(errors, body, 'maxClaims', 1, 20, 'Số lần từ 1 đến 20', 3),
      url: text(errors, body, 'url', 500),
      price: optionalInt(errors, body, 'price', 0, 1e12, 'Giá là số đồng nguyên, không âm'),
    };
  }

  private async checkRefs(tx: Tx, vendorId: string | null, libraryId: string, user: Principal, errors: Errors) {
    mustCover(user, libraryId);
    const [library] = await tx.query(sql`SELECT 1 FROM iam.library WHERE id = ${libraryId}`);
    if (!library) errors.libraryId = 'Không có cơ sở này';
    if (vendorId) {
      const [vendor] = await tx.query<{ active: boolean }>(sql`SELECT active FROM acquisition.vendor WHERE id = ${vendorId}`);
      if (!vendor || !vendor.active) errors.vendorId = 'Nhà cung cấp không còn dùng được';
    }
    check(errors);
  }

  async create(body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const instanceId = uuid(errors, body, 'instanceId', 'Hãy chọn biểu ghi tạp chí');
    const f = this.fields(body, errors);
    if (f.startsOn && f.endsOn && f.endsOn < f.startsOn) errors.endsOn = 'Ngày hết hạn không được trước ngày bắt đầu';
    check(errors);
    return this.db.transaction(async (tx) => {
      const [instance] = await tx.query<{ kind: string }>(sql`SELECT kind FROM catalog.instance WHERE id = ${instanceId}`);
      if (!instance) throw invalid({ instanceId: 'Không có biểu ghi này' });
      if (instance.kind !== 'journal') throw invalid({ instanceId: 'Biểu ghi này không phải tạp chí' });
      await this.checkRefs(tx, f.vendorId, f.libraryId!, user, errors);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO serial.subscription (instance_id, vendor_id, library_id, medium, starts_on, ends_on, call_number, loan_type, loan_after_days,
                                         create_item, barcode_prefix, grace_days, claim_after_days, max_claims, url, price, created_by)
        VALUES (${instanceId}, ${f.vendorId}, ${f.libraryId}, ${f.medium}, ${f.startsOn}, ${f.endsOn}, ${f.callNumber}, ${f.loanType}, ${f.loanAfterDays},
                ${f.createItem}, ${f.barcodePrefix}, ${f.graceDays}, ${f.claimAfterDays}, ${f.maxClaims}, ${f.url}, ${f.price}, ${actor})
        RETURNING id`);
      await audit(tx, actor, 'serial.subscription.create', `subscription:${row!.id}`, { instanceId, medium: f.medium, libraryId: f.libraryId });
      return { id: row!.id };
    });
  }

  async update(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const f = this.fields(body, errors);
    const status = oneOf(errors, body, 'status', ['active', 'paused'] as const, 'active');
    if (f.startsOn && f.endsOn && f.endsOn < f.startsOn) errors.endsOn = 'Ngày hết hạn không được trước ngày bắt đầu';
    check(errors);
    return this.db.transaction(async (tx) => {
      const current = await this.subscription(tx, id, user, true);
      if (current.status === 'cancelled' || current.status === 'expired') throw refuse('wrong_status', 'Đăng ký này đã kết thúc, không sửa được.');
      await this.checkRefs(tx, f.vendorId, f.libraryId!, user, errors);
      await tx.query(sql`
        UPDATE serial.subscription
           SET vendor_id = ${f.vendorId}, library_id = ${f.libraryId}, medium = ${f.medium}, status = ${status}, starts_on = ${f.startsOn}, ends_on = ${f.endsOn},
               call_number = ${f.callNumber}, loan_type = ${f.loanType}, loan_after_days = ${f.loanAfterDays}, create_item = ${f.createItem},
               barcode_prefix = ${f.barcodePrefix}, grace_days = ${f.graceDays}, claim_after_days = ${f.claimAfterDays}, max_claims = ${f.maxClaims},
               url = ${f.url}, price = ${f.price}
         WHERE id = ${id}`);
      await audit(tx, actor, 'serial.subscription.update', `subscription:${id}`, { status, medium: f.medium });
      return { id };
    });
  }

  async cancel(id: string, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      await this.subscription(tx, id, user);
      const [done] = await tx.query(sql`
        UPDATE serial.subscription SET status = 'cancelled', ends_on = greatest(starts_on, least(coalesce(ends_on, current_date), current_date))
         WHERE id = ${id} AND status IN ('active','paused') RETURNING id`);
      if (!done) throw refuse('wrong_status', 'Đăng ký này đã kết thúc.');
      // Số dự kiến chưa tới chỉ là dự báo nên bỏ đi; số đã nhận hay đang đòi giữ nguyên.
      const dropped = await tx.query(sql`DELETE FROM serial.issue WHERE subscription_id = ${id} AND status = 'expected' RETURNING id`);
      await audit(tx, actor, 'serial.subscription.cancel', `subscription:${id}`, { dropped: dropped.length });
      return { id, status: 'cancelled' };
    });
  }

  /** Đọc chu kỳ từ thân yêu cầu. */
  private pattern(body: Raw, errors: Errors): Pattern {
    const skip = body.skipMonths ?? [];
    let skipMonths: number[] = [];
    if (!Array.isArray(skip) || !skip.every((m) => Number.isInteger(m) && m >= 1 && m <= 12)) errors.skipMonths = 'Tháng bỏ qua từ 1 đến 12';
    else skipMonths = [...new Set(skip as number[])].sort((a, b) => a - b);
    if (skipMonths.length === 12) errors.skipMonths = 'Không thể bỏ qua cả 12 tháng';
    const per = optionalInt(errors, body, 'enum2PerEnum1', 1, 366, 'Số số mỗi tập từ 1 đến 366');
    return {
      freqUnit: oneOf(errors, body, 'freqUnit', UNITS),
      issuesPerUnit: int(errors, body, 'issuesPerUnit', 1, 366, 'Từ 1 đến 366', 1),
      unitsPerIssue: int(errors, body, 'unitsPerIssue', 1, 60, 'Từ 1 đến 60', 1),
      enum1Caption: text(errors, body, 'enum1Caption', 20),
      enum2Caption: text(errors, body, 'enum2Caption', 20),
      enum2PerEnum1: per,
      chronCaption: text(errors, body, 'chronCaption', 20),
      skipMonths,
      firstExpected: date(errors, body, 'firstExpected', 'Hãy nhập ngày dự kiến nhận số đầu') ?? '2000-01-01',
      firstEnum1: int(errors, body, 'firstEnum1', 0, 100000, 'Từ 0 đến 100000', 1),
      firstEnum2: int(errors, body, 'firstEnum2', 0, 100000, 'Từ 0 đến 100000', 1),
      leadDays: int(errors, body, 'leadDays', 0, 365, 'Từ 0 đến 365', 0),
    };
  }

  /**
   * Đặt chu kỳ. `preview: true` chỉ tính 5 số đầu để xem thử, không ghi. Ghi thì xoá rồi sinh lại các số còn "chờ nhận" tới
   * ngày xa nhất đã sinh trước đó; số đã nhận, đang đòi hay thiếu giữ nguyên.
   */
  async setPattern(id: string, body: Raw, user: Principal) {
    const dry = body.preview === true;
    if (!dry) await this.requireOn();
    const actor = dry ? null : actorOf(user);
    const errors: Errors = {};
    const pattern = this.pattern(body, errors);
    check(errors);
    try {
      preview(pattern, 5);
    } catch {
      throw invalid({ skipMonths: 'Chu kỳ này không sinh được số nào' });
    }
    if (dry) return { saved: false, preview: preview(pattern, 5) };
    return this.db.transaction(async (tx) => {
      await this.subscription(tx, id, user, true);
      await tx.query(sql`
        INSERT INTO serial.pattern (subscription_id, freq_unit, issues_per_unit, units_per_issue, enum1_caption, enum2_caption, enum2_per_enum1,
                                    chron_caption, skip_months, first_expected, first_enum1, first_enum2, lead_days)
        VALUES (${id}, ${pattern.freqUnit}, ${pattern.issuesPerUnit}, ${pattern.unitsPerIssue}, ${pattern.enum1Caption}, ${pattern.enum2Caption},
                ${pattern.enum2PerEnum1}, ${pattern.chronCaption}, ${pattern.skipMonths}::int[], ${pattern.firstExpected}, ${pattern.firstEnum1},
                ${pattern.firstEnum2}, ${pattern.leadDays})
        ON CONFLICT (tenant_id, subscription_id) DO UPDATE
           SET freq_unit = EXCLUDED.freq_unit, issues_per_unit = EXCLUDED.issues_per_unit, units_per_issue = EXCLUDED.units_per_issue,
               enum1_caption = EXCLUDED.enum1_caption, enum2_caption = EXCLUDED.enum2_caption, enum2_per_enum1 = EXCLUDED.enum2_per_enum1,
               chron_caption = EXCLUDED.chron_caption, skip_months = EXCLUDED.skip_months, first_expected = EXCLUDED.first_expected,
               first_enum1 = EXCLUDED.first_enum1, first_enum2 = EXCLUDED.first_enum2, lead_days = EXCLUDED.lead_days`);
      const dropped = await tx.query<{ expectedOn: string }>(sql`
        DELETE FROM serial.issue WHERE subscription_id = ${id} AND status = 'expected' AND kind = 'regular' RETURNING expected_on::text AS "expectedOn"`);
      const until = dropped.map(({ expectedOn }) => expectedOn).sort().at(-1);
      const created = until ? await this.generate(tx, id, until) : 0;
      await audit(tx, actor, 'serial.pattern.set', `subscription:${id}`, { freqUnit: pattern.freqUnit, dropped: dropped.length, created });
      return { saved: true, preview: preview(pattern, 5), regenerated: created };
    });
  }

  /**
   * Sinh các số dự kiến tới ngày `until` (kể cả), nối tiếp số thường cuối cùng. Gọi lại không sinh trùng. Khoá dòng đăng ký
   * nên hai lần sinh cùng lúc xếp hàng. Trả số số mới.
   */
  protected async generate(tx: Tx, id: string, until: string): Promise<number> {
    await tx.query(sql`SELECT 1 FROM serial.subscription WHERE id = ${id} FOR UPDATE`);
    const [pattern] = await tx.query<Pattern & Record<string, unknown>>(sql`SELECT freq_unit AS "freqUnit", issues_per_unit AS "issuesPerUnit", units_per_issue AS "unitsPerIssue", enum1_caption AS "enum1Caption", enum2_caption AS "enum2Caption", enum2_per_enum1 AS "enum2PerEnum1", chron_caption AS "chronCaption", skip_months AS "skipMonths", first_expected::text AS "firstExpected", first_enum1 AS "firstEnum1", first_enum2 AS "firstEnum2", lead_days AS "leadDays" FROM serial.pattern WHERE subscription_id = ${id}`);
    if (!pattern) throw refuse('no_pattern', 'Hãy đặt chu kỳ phát hành trước.');
    const [last] = await tx.query<{ seq: number; enum1: number; enum2: number; expectedOn: string }>(sql`
      SELECT seq, enum1, enum2, expected_on::text AS "expectedOn" FROM serial.issue
       WHERE subscription_id = ${id} AND kind = 'regular' ORDER BY seq DESC, expected_on DESC LIMIT 1`);
    const made = predictUntil(pattern, last ?? null, until, MAX_FORECAST);
    if (!made.length) return 0;
    const rows = await tx.query(sql`
      INSERT INTO serial.issue (subscription_id, seq, enum1, enum2, chron_year, chron_month, label, expected_on)
      SELECT ${id}, * FROM unnest(${made.map((m) => m.seq)}::int[], ${made.map((m) => m.enum1)}::int[], ${made.map((m) => m.enum2)}::int[],
                                  ${made.map((m) => m.chronYear)}::int[], ${made.map((m) => m.chronMonth)}::int[], ${made.map((m) => m.label)}::text[],
                                  ${made.map((m) => m.expectedOn)}::date[])
      ON CONFLICT DO NOTHING RETURNING id`);
    return rows.length;
  }

  async forecast(id: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Errors = {};
    const today = todayVn();
    const until = date(errors, body, 'until') ?? addDays(today, HORIZON_DAYS);
    if (until > addDays(today, 5 * 366)) errors.until = 'Chỉ dự báo tối đa 5 năm';
    check(errors);
    return this.db.transaction(async (tx) => {
      const subscription = await this.subscription(tx, id, user, true);
      if (subscription.status !== 'active') throw refuse('wrong_status', 'Chỉ sinh số cho đăng ký đang hoạt động.');
      const end = subscription.endsOn && subscription.endsOn < until ? subscription.endsOn : until;
      const created = await this.generate(tx, id, end);
      await audit(tx, actor, 'serial.issue.forecast', `subscription:${id}`, { until: end, created });
      return { created, until: end };
    });
  }

  /** Việc nền: kéo dài dự báo tới một năm kể từ hôm nay cho đăng ký đang hoạt động đã có số. Gọi lại không sinh trùng. */
  async extendForecasts(): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    const horizon = addDays(todayVn(), HORIZON_DAYS);
    const ids = await this.db.transaction((tx) => tx.query<{ id: string }>(sql`
      SELECT s.id FROM serial.subscription s
       WHERE s.status = 'active' AND (s.ends_on IS NULL OR s.ends_on >= current_date)
         AND EXISTS (SELECT FROM serial.pattern p WHERE (p.tenant_id, p.subscription_id) = (s.tenant_id, s.id))
         AND EXISTS (SELECT FROM serial.issue x WHERE (x.tenant_id, x.subscription_id) = (s.tenant_id, s.id))
       ORDER BY s.id LIMIT 500`));
    let total = 0;
    for (const { id } of ids) {
      total += await this.db.transaction(async (tx) => {
        const [sub] = await tx.query<{ endsOn: string | null }>(sql`SELECT ends_on::text AS "endsOn" FROM serial.subscription WHERE id = ${id}`);
        const created = await this.generate(tx, id, sub?.endsOn && sub.endsOn < horizon ? sub.endsOn : horizon);
        if (created) await audit(tx, null, 'serial.issue.forecast', `subscription:${id}`, { until: horizon, created });
        return created;
      });
    }
    return total;
  }

  async issues(id: string, user: Principal, statuses?: string) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled, issues: [] };
    const wanted = (statuses ?? '').split(',').filter((s) => ['expected', 'arrived', 'late', 'claimed', 'missing', 'unavailable', 'bound'].includes(s));
    return this.db.transaction(async (tx) => {
      const subscription = await this.subscription(tx, id, user);
      const prefix = (subscription.barcodePrefix as string | null) ?? null;
      const rows = await tx.query<Record<string, unknown> & { seq: number }>(sql`
        SELECT i.id, i.subscription_id AS "subscriptionId", i.seq, i.enum1, i.enum2, i.label, i.kind, i.expected_on::text AS "expectedOn", i.received_on::text AS "receivedOn", i.status, i.missing_reason AS "missingReason", i.item_id AS "itemId", it.barcode, i.binding_id AS "bindingId", i.claim_count AS "claimCount", i.note, greatest(0, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - i.expected_on) AS "daysLate" FROM serial.issue i LEFT JOIN catalog.item it ON (it.tenant_id, it.id) = (i.tenant_id, i.item_id)
         WHERE i.subscription_id = ${id} AND (${wanted.length === 0}::boolean OR i.status = ANY (${wanted}::text[]))
         ORDER BY i.expected_on, i.seq, i.id LIMIT 1000`);
      return {
        enabled, subscriptionId: subscription.id,
        issues: rows.map((row) => ({ ...row, suggestedBarcode: prefix ? `${prefix}-${row.seq}` : null })),
      };
    });
  }

  /**
   * Holdings tóm tắt, tính khi đọc. Người có vai trò `serials_clerk` (ứng dụng thủ thư) xem bản đầy đủ: thêm số thiếu và MARC
   * 853/863. Mọi người khác, hay khi gọi với `?public=1`, chỉ nhận bản công khai: biểu ghi đã công bố, chỉ khoảng đã nhận,
   * không nhà cung cấp, giá hay mã vạch. Tuyến khai `anyone` nên không từ chối ai; người không đủ vai trò xin bản đầy đủ
   * được bản công khai, không có gì lộ thêm.
   */
  async holdings(id: string, user: Principal | null, asPublic: boolean) {
    const enabled = await this.features.isOn(FEATURE);
    if (!enabled) return { enabled };
    const publicView = asPublic || !user || user.app !== 'admin' || !user.roles.some(({ role }) => role === ROLE);
    return this.db.transaction(async (tx) => {
      const subscription = await this.subscription(tx, id, publicView ? null : user);
      if (publicView) {
        const [open] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${subscription.instanceId} AND visibility = 'public'`);
        if (!open) throw new NotFoundException();
      }
      const [pattern] = await tx.query<Pattern & Record<string, unknown>>(sql`SELECT freq_unit AS "freqUnit", issues_per_unit AS "issuesPerUnit", units_per_issue AS "unitsPerIssue", enum1_caption AS "enum1Caption", enum2_caption AS "enum2Caption", enum2_per_enum1 AS "enum2PerEnum1", chron_caption AS "chronCaption", skip_months AS "skipMonths", first_expected::text AS "firstExpected", first_enum1 AS "firstEnum1", first_enum2 AS "firstEnum2", lead_days AS "leadDays" FROM serial.pattern WHERE subscription_id = ${id}`);
      if (!pattern) return { enabled, summary: '', runs: [], ...(publicView ? {} : { missing: [], marc: [] }) };
      const issues = await tx.query<HoldingIssue & Record<string, unknown>>(sql`
        SELECT seq, enum1, enum2, chron_year AS "chronYear", chron_month AS "chronMonth", label, kind, status
          FROM serial.issue WHERE subscription_id = ${id} ORDER BY seq, expected_on`);
      const result: Holdings = holdings(pattern, issues);
      if (publicView) return { enabled, summary: result.summary, runs: result.runs.map(({ text: t }) => t) };
      return { enabled, ...result, marc: marcHoldings(pattern, issues) };
    });
  }
}

