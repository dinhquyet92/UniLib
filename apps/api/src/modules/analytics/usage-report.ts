import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { firstDay, lastDay, type Month, monthList } from './months.js';
import { maskGroups, masked, SMALL } from './privacy.js';

const TOP = 20;
export const GROUPS = ['month', 'collection', 'type'] as const;
export type Group = (typeof GROUPS)[number];

const METRICS = ['totalInvestigations', 'uniqueInvestigations', 'totalRequests', 'uniqueRequests'] as const;
type Metrics<T = number> = Record<(typeof METRICS)[number], T>;
const ZERO: Metrics = { totalInvestigations: 0, uniqueInvestigations: 0, totalRequests: 0, uniqueRequests: 0 };
const plus = (a: Metrics, b: Metrics): Metrics => Object.fromEntries(METRICS.map((m) => [m, a[m] + b[m]])) as Metrics;

interface Row extends Metrics {
  /** Tháng, mã bộ sưu tập, hoặc loại tài liệu. null: chưa thuộc bộ sưu tập nào, hoặc biểu ghi đã xoá. */
  readonly key: string | null;
  readonly label: string | null;
}

/** Số liệu cho màn hình Thống kê lượt tải (docs/dac-ta/bao-quan-thong-ke.md, mục 4). Mỗi câu lệnh chỉ đọc một schema. */
export async function usageReport(tx: Tx, from: Month, to: Month, group: Group) {
  const [first, last] = [firstDay(from), lastDay(to)];
  const byMonth = await tx.query<Metrics & { month: string }>(sql`
    SELECT to_char(day, 'YYYY-MM') AS month, sum(total_investigations)::int AS "totalInvestigations", sum(unique_investigations)::int AS "uniqueInvestigations",
           sum(total_requests)::int AS "totalRequests", sum(unique_requests)::int AS "uniqueRequests"
      FROM analytics.item_usage_daily WHERE day BETWEEN ${first}::date AND ${last}::date GROUP BY 1`);
  const byItem = await tx.query<Metrics & { id: string }>(sql`
    SELECT instance_id AS id, sum(total_investigations)::int AS "totalInvestigations", sum(unique_investigations)::int AS "uniqueInvestigations",
           sum(total_requests)::int AS "totalRequests", sum(unique_requests)::int AS "uniqueRequests"
      FROM analytics.item_usage_daily WHERE day BETWEEN ${first}::date AND ${last}::date GROUP BY 1
     ORDER BY sum(total_requests) DESC, sum(total_investigations) DESC, instance_id`);
  const [excluded] = await tx.query<{ robots: number; dropped: number }>(sql`
    SELECT coalesce(sum(robots), 0)::int AS robots, coalesce(sum(dropped), 0)::int AS dropped
      FROM analytics.usage_excluded_daily WHERE day BETWEEN ${first}::date AND ${last}::date`);
  const [state] = await tx.query<{ since: string }>(sql`SELECT counter_since::text AS since FROM analytics.setting_counter`);

  const top = byItem.filter((item) => item.totalRequests >= SMALL).slice(0, TOP);
  const titles = await tx.query<{ id: string; title: string }>(sql`SELECT id, title FROM catalog.instance WHERE id = ANY (${top.map((t) => t.id)}::uuid[])`);
  const titleOf = new Map(titles.map((t) => [t.id, t.title]));

  return {
    from, to, group,
    since: state?.since ?? null,
    totals: byMonth.reduce<Metrics>(plus, ZERO),
    ...excluded!,
    rows: group === 'month' ? months(byMonth, from, to) : hideSmall(await grouped(tx, byItem, group)),
    /** Chỉ tài liệu có từ 5 lượt tải; số khác từ 1 đến 4 thì null. */
    top: top.map(({ id, ...item }) => ({
      instanceId: id, title: titleOf.get(id) ?? null,
      ...(Object.fromEntries(METRICS.map((m) => [m, masked(item[m])])) as Metrics<number | null>),
    })),
  };
}

function months(rows: readonly (Metrics & { month: string })[], from: Month, to: Month): Row[] {
  const found = new Map(rows.map(({ month, ...metrics }) => [month, metrics]));
  return monthList(from, to).map((month) => ({ key: month, label: null, ...(found.get(month) ?? ZERO) }));
}

async function grouped(tx: Tx, items: readonly (Metrics & { id: string })[], group: 'collection' | 'type'): Promise<Row[]> {
  const ids = items.map((item) => item.id);
  // Một tài liệu ở nhiều bộ sưu tập thì tính cho từng bộ, nên cộng các dòng có thể lớn hơn tổng.
  const places = group === 'type'
    ? await tx.query<{ id: string; key: string; label: string | null }>(sql`SELECT id, kind AS key, NULL AS label FROM catalog.instance WHERE id = ANY (${ids}::uuid[])`)
    : await tx.query<{ id: string; key: string; label: string | null }>(sql`
        SELECT x.instance_id AS id, c.id AS key, c.name->>'vi' AS label
          FROM catalog.instance_collection x JOIN catalog.collection c ON (c.tenant_id, c.id) = (x.tenant_id, x.collection_id)
         WHERE x.instance_id = ANY (${ids}::uuid[])`);
  const placesOf = new Map<string, { key: string | null; label: string | null }[]>();
  for (const { id, key, label } of places) placesOf.set(id, [...(placesOf.get(id) ?? []), { key, label }]);
  const out = new Map<string | null, Row>();
  for (const item of items) {
    for (const { key, label } of placesOf.get(item.id) ?? [{ key: null, label: null }]) {
      out.set(key, { key, label, ...plus(out.get(key) ?? ZERO, item) });
    }
  }
  return [...out.values()].sort((a, b) => b.totalRequests - a.totalRequests || b.totalInvestigations - a.totalInvestigations);
}

/** Ẩn nhóm dưới 5 ở từng cột (docs/dac-ta/analytics.md, mục 3). */
function hideSmall(rows: readonly Row[]): (Pick<Row, 'key' | 'label'> & Metrics<number | null>)[] {
  const columns = METRICS.map((metric) => maskGroups(rows.map((row) => ({ count: row[metric] }))).map(({ count }) => count));
  return rows.map(({ key, label }, i) => ({
    key, label, ...(Object.fromEntries(METRICS.map((metric, at) => [metric, columns[at]![i] ?? null])) as Metrics<number | null>),
  }));
}
