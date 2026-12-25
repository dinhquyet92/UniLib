import { ConflictException, NotFoundException } from '@nestjs/common';
import type { EresourceEvents } from '@unilib/contracts/events/eresource';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';
import type { Features } from '../events/public/features.js';
import { CounterError, parseCounter } from './counter.js';

export const FEATURE = 'acquisitions'; // module acquisition khai cờ
export const WARN_DAYS = 60;

type Raw = Record<string, unknown>;
const emit = emitter<EresourceEvents>();
const refuse = (code: string, message: string) => new ConflictException({ code, message });
const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim() : '');
const date = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value) ? value : null;
};

/** Cơ sở dữ liệu mua: hợp đồng, số liệu COUNTER, chi phí mỗi lượt, sắp hết hạn (docs/dac-ta/eresource.md). */
export class Eresources {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  private async requireOn(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng cơ sở dữ liệu mua đang tắt. Quản trị trường bật ở mục Tính năng.');
  }

  async list() {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const resources = await tx.query<{ id: string; name: string; provider: string | null; url: string | null }>(sql`
        SELECT id, name, provider, url FROM eresource.resource ORDER BY name`);
      // Chi phí mỗi lượt: các tháng nằm trong hợp đồng; mỗi tháng lấy mã báo cáo có tổng lớn nhất để không cộng trùng.
      const subscriptions = await tx.query<{
        id: string; resourceId: string; contractNo: string | null; startsOn: string; endsOn: string; cost: number; uses: number; daysLeft: number; renewed: boolean;
      }>(sql`
        SELECT s.id, s.resource_id AS "resourceId", s.contract_no AS "contractNo",
               s.starts_on::text AS "startsOn", s.ends_on::text AS "endsOn", s.cost::float8 AS cost,
               (s.ends_on - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "daysLeft",
               EXISTS (SELECT FROM eresource.subscription n WHERE (n.tenant_id, n.resource_id) = (s.tenant_id, s.resource_id) AND n.ends_on > s.ends_on) AS renewed,
               (SELECT coalesce(sum(best), 0)::float8 FROM (
                  SELECT month, max(total) AS best FROM (
                    SELECT u.month, u.report, sum(u.count) AS total FROM eresource.usage u
                     WHERE (u.tenant_id, u.resource_id) = (s.tenant_id, s.resource_id)
                       AND u.month BETWEEN date_trunc('month', s.starts_on) AND s.ends_on
                       AND u.metric = CASE WHEN EXISTS (SELECT FROM eresource.usage x
                                                          WHERE (x.tenant_id, x.resource_id) = (s.tenant_id, s.resource_id)
                                                            AND x.metric = 'Unique_Item_Requests'
                                                            AND x.month BETWEEN date_trunc('month', s.starts_on) AND s.ends_on)
                                           THEN 'Unique_Item_Requests' ELSE 'Total_Item_Requests' END
                     GROUP BY u.month, u.report) per_report GROUP BY month) per_month) AS uses
          FROM eresource.subscription s ORDER BY s.ends_on DESC, s.id`);
      const usage = await tx.query<{ resourceId: string; report: string; months: number; lastMonth: string }>(sql`
        SELECT resource_id AS "resourceId", report, count(DISTINCT month)::int AS months, to_char(max(month), 'YYYY-MM') AS "lastMonth"
          FROM eresource.usage GROUP BY resource_id, report ORDER BY report`);
      return {
        enabled,
        warnDays: WARN_DAYS,
        resources: resources.map((resource) => ({
          ...resource,
          subscriptions: subscriptions
            .filter(({ resourceId }) => resourceId === resource.id)
            .map(({ resourceId: _, ...s }) => ({ ...s, costPerUse: s.uses > 0 ? Math.round(s.cost / s.uses) : null })),
          usage: usage.filter(({ resourceId }) => resourceId === resource.id).map(({ resourceId: _, ...u }) => u),
        })),
      };
    });
  }

  private fields(body: Raw) {
    const errors: Record<string, string> = {};
    const name = clean(body.name);
    const provider = clean(body.provider) || null;
    const url = clean(body.url) || null;
    if (!name || name.length > 200) errors.name = 'Hãy nhập tên, tối đa 200 ký tự';
    if (provider && provider.length > 200) errors.provider = 'Dài quá 200 ký tự';
    if (url && (!/^https?:\/\//.test(url) || url.length > 500)) errors.url = 'Địa chỉ bắt đầu bằng http:// hoặc https://';
    if (Object.keys(errors).length) throw invalid(errors);
    return { name, provider, url };
  }

  async save(id: string | null, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const { name, provider, url } = this.fields(body);
    return this.db.transaction(async (tx) => {
      const [taken] = await tx.query(sql`SELECT 1 FROM eresource.resource WHERE name = ${name} AND id IS DISTINCT FROM ${id}::uuid`);
      if (taken) throw invalid({ name: 'Đã có cơ sở dữ liệu mang tên này' });
      const [row] = id
        ? await tx.query<{ id: string }>(sql`UPDATE eresource.resource SET name = ${name}, provider = ${provider}, url = ${url} WHERE id = ${id} RETURNING id`)
        : await tx.query<{ id: string }>(sql`INSERT INTO eresource.resource (name, provider, url) VALUES (${name}, ${provider}, ${url}) RETURNING id`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, id ? 'eresource.update' : 'eresource.create', `eresource:${row.id}`, { name, provider, url });
      return { id: row.id };
    });
  }

  private async exists(tx: Tx, id: string): Promise<void> {
    const [row] = await tx.query(sql`SELECT 1 FROM eresource.resource WHERE id = ${id} FOR UPDATE`);
    if (!row) throw new NotFoundException();
  }

  async subscribe(resourceId: string, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const errors: Record<string, string> = {};
    const contractNo = clean(body.contractNo) || null;
    const startsOn = date(body.startsOn);
    const endsOn = date(body.endsOn);
    const cost = body.cost;
    if (contractNo && contractNo.length > 100) errors.contractNo = 'Dài quá 100 ký tự';
    if (!startsOn) errors.startsOn = 'Hãy chọn ngày bắt đầu';
    if (!endsOn) errors.endsOn = 'Hãy chọn ngày kết thúc';
    else if (startsOn && endsOn < startsOn) errors.endsOn = 'Ngày kết thúc không trước ngày bắt đầu';
    if (typeof cost !== 'number' || !Number.isSafeInteger(cost) || cost < 0 || cost > 1e12) errors.cost = 'Giá trị là số đồng nguyên, không âm';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      await this.exists(tx, resourceId);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO eresource.subscription (resource_id, contract_no, starts_on, ends_on, cost)
        VALUES (${resourceId}, ${contractNo}, ${startsOn}, ${endsOn}, ${cost as number}) RETURNING id`);
      await audit(tx, actor, 'eresource.subscription.create', `eresource:${resourceId}`, { contractNo, startsOn, endsOn, cost });
      return { id: row!.id };
    });
  }

  async unsubscribe(id: string, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ resourceId: string }>(sql`
        DELETE FROM eresource.subscription WHERE id = ${id}
        RETURNING resource_id AS "resourceId", contract_no, starts_on::text, ends_on::text, cost`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, 'eresource.subscription.delete', `eresource:${row.resourceId}`, row);
      return { id };
    });
  }

  /** Thay toàn bộ số của cùng mã báo cáo và tháng, nên nhập lại không nhân đôi. */
  async importUsage(resourceId: string, file: Buffer, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    let parsed;
    try {
      parsed = parseCounter(file.toString('utf8'));
    } catch (error) {
      if (error instanceof CounterError) throw invalid({ file: error.message });
      throw error;
    }
    const { report, counts } = parsed;
    const months = [...new Set(counts.map(({ month }) => month))].sort();
    return this.db.transaction(async (tx) => {
      await this.exists(tx, resourceId); // khoá dòng: hai lần nhập cùng lúc xếp hàng
      await tx.query(sql`DELETE FROM eresource.usage WHERE resource_id = ${resourceId} AND report = ${report} AND month = ANY (${months}::date[])`);
      await tx.query(sql`
        INSERT INTO eresource.usage (resource_id, report, month, metric, count)
        SELECT ${resourceId}, ${report}, * FROM unnest(${counts.map(({ month }) => month)}::date[],
               ${counts.map(({ metric }) => metric)}::text[], ${counts.map(({ count }) => count)}::bigint[])`);
      await audit(tx, actor, 'eresource.usage.import', `eresource:${resourceId}`, { report, months });
      return { report, months: months.map((month) => month.slice(0, 7)) };
    });
  }

  /** Một câu UPDATE đánh dấu rồi mới phát, nên hai worker cùng chạy không phát hai lần. */
  @BackgroundJob({ name: 'Nhắc cơ sở dữ liệu sắp hết hạn', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async warnExpiring(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) return;
    await this.db.transaction(async (tx) => {
      const due = await tx.query<{ resourceId: string; endsOn: string; daysLeft: number }>(sql`
        UPDATE eresource.subscription s SET expiry_notified_at = now()
         WHERE s.expiry_notified_at IS NULL
           AND s.ends_on BETWEEN (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + ${WARN_DAYS}::int
           AND NOT EXISTS (SELECT FROM eresource.subscription n WHERE (n.tenant_id, n.resource_id) = (s.tenant_id, s.resource_id) AND n.ends_on > s.ends_on)
        RETURNING s.resource_id AS "resourceId", s.ends_on::text AS "endsOn", (s.ends_on - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "daysLeft"`);
      for (const { resourceId, endsOn, daysLeft } of due) {
        await emit(tx, 'vn.edu.unilib.eresource.expiring.v1', `eresources/${resourceId}`, { resourceId, endsOn, daysLeft });
      }
    });
  }
}
