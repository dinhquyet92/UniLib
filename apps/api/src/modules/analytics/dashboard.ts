import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { spendByUnit } from '../acquisition/public/spend.js';
import { unmetSearches } from '../discovery/public/unmet.js';
import { maskGroups, masked, SMALL } from './privacy.js';
import { loadSettings } from './settings.js';
import { type Cell, csv } from './table.js';

export const PERIODS = [3, 6, 12, 24, 36] as const;
const TOP = 20;
const SAMPLE = 50;
const EXPORT_LIMIT = 20_000;
const KINDS: Record<string, string> = {
  book: 'Sách', textbook: 'Giáo trình', thesis: 'Khoá luận, luận văn', article: 'Bài báo', journal: 'Tạp chí',
  dataset: 'Dữ liệu', audio: 'Âm thanh', video: 'Video', map: 'Bản đồ',
  learning_object: 'Học liệu điện tử', learning_resource: 'Khoá học trực tuyến', other: 'Tài liệu khác',
};

/** Ngày đầu của tháng cách đây `back` tháng, dạng yyyy-mm-01. */
export function monthStart(day: string, back: number): string {
  const [year, month] = day.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 10);
}
const monthsFrom = (from: string, count: number) => Array.from({ length: count }, (_, i) => monthStart(from, -i).slice(0, 7));
const ratio = (loans: number, copies: number) => (copies ? Math.round((loans / copies) * 100) / 100 : null);
const sum = <T>(rows: readonly T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0);
const tally = <T>(rows: readonly T[], key: (row: T) => string, value: (row: T) => number) => {
  const out = new Map<string, number>();
  for (const row of rows) out.set(key(row), (out.get(key(row)) ?? 0) + value(row));
  return out;
};

export interface UnusedItem {
  readonly instanceId: string;
  readonly title: string;
  readonly kind: string;
  readonly year: number | null;
  readonly copies: number;
}

/**
 * Tài liệu có bản in hoặc bản số mà trong `months` tháng qua không ai mượn, không ai mở đọc. Biểu ghi mới tạo trong
 * kỳ thì chưa tính. Lượt đọc online chỉ có từ lúc bắt đầu gom.
 */
export async function unused(tx: Tx, months: number, limit: number): Promise<{ total: number; items: UnusedItem[] }> {
  const day = today();
  const [edge] = await tx.query<{ cutoff: string }>(sql`SELECT (${day}::date - make_interval(months => ${months}))::date::text AS cutoff`);
  const cutoff = edge!.cutoff;
  const lent = await tx.query<{ id: string }>(sql`
    SELECT DISTINCT item_id AS id FROM circulation.loan
     WHERE returned_at IS NULL OR checked_out_at >= ${cutoff}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'`);
  const read = await tx.query<{ id: string }>(sql`SELECT DISTINCT instance_id AS id FROM analytics.reading_daily WHERE day >= ${cutoff}::date`);
  const digital = await tx.query<{ id: string }>(sql`SELECT DISTINCT instance_id AS id FROM repository.digital_object`);
  const rows = await tx.query<UnusedItem & { total: number }>(sql`
    SELECT i.id AS "instanceId", repository.shown_title(i.tenant_id, i.id, i.title) AS title, i.kind, i.published_year AS year, c.copies, count(*) OVER ()::int AS total
      FROM catalog.instance i
      CROSS JOIN LATERAL (SELECT count(*)::int AS copies FROM catalog.item t WHERE t.instance_id = i.id AND t.condition = 'normal') c
     WHERE i.visibility <> 'withdrawn' AND i.created_at < ${cutoff}::date
       AND (c.copies > 0 OR i.id = ANY (${digital.map((r) => r.id)}::uuid[]))
       AND i.id <> ALL (${read.map((r) => r.id)}::uuid[])
       AND NOT EXISTS (SELECT FROM catalog.item t WHERE t.instance_id = i.id AND t.id = ANY (${lent.map((r) => r.id)}::uuid[]))
     ORDER BY i.created_at, i.id LIMIT ${limit}`);
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _, ...item }) => item) };
}

export async function unusedCsv(tx: Tx): Promise<string> {
  const { items } = await unused(tx, (await loadSettings(tx)).unusedMonths, EXPORT_LIMIT);
  const head: Cell[] = ['Nhan đề', 'Loại', 'Năm', 'Số bản in', 'Mã biểu ghi'];
  return csv([head, ...items.map((i) => [i.title, KINDS[i.kind] ?? i.kind, i.year, i.copies, i.instanceId])]);
}

/** Bảng điều khiển trong `months` tháng gần nhất, tính cả tháng này. Mỗi câu lệnh chỉ đọc một schema. */
export async function dashboard(tx: Tx, months: number) {
  const day = today();
  const from = monthStart(day, months - 1);

  const loans = await tx.query<{ itemId: string; month: string; n: number }>(sql`
    SELECT item_id AS "itemId", to_char(checked_out_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') AS month, count(*)::int AS n
      FROM circulation.loan
     WHERE checked_out_at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
     GROUP BY 1, 2`);
  const reads = await tx.query<{ instanceId: string; month: string; n: number }>(sql`
    SELECT instance_id AS "instanceId", to_char(day, 'YYYY-MM') AS month, sum(requests)::int AS n
      FROM analytics.reading_daily WHERE day >= ${from}::date GROUP BY 1, 2`);
  const searches = await tx.query<{ month: string; n: number; misses: number }>(sql`
    SELECT month, sum(n)::int AS n, sum(misses)::int AS misses FROM (
      SELECT to_char(searched_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') AS month, count(*) AS n, count(*) FILTER (WHERE results = 0) AS misses
        FROM discovery.search_log WHERE searched_at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' GROUP BY 1
      UNION ALL
      SELECT to_char(week, 'YYYY-MM'), sum(searches), sum(misses) FROM discovery.search_weekly WHERE week >= ${from}::date GROUP BY 1) x
     GROUP BY month`);
  const groups = await tx.query<{ group: string | null; count: number }>(sql`
    SELECT patron_group AS "group", count(*)::int AS count FROM discovery.search_log
     WHERE searched_at >= now() - interval '90 days' GROUP BY 1 ORDER BY 2 DESC`);

  const items = await tx.query<{ id: string; instanceId: string }>(sql`
    SELECT id, instance_id AS "instanceId" FROM catalog.item WHERE id = ANY (${[...new Set(loans.map((l) => l.itemId))]}::uuid[])`);
  const instanceOf = new Map(items.map((i) => [i.id, i.instanceId]));
  const loanBy = tally(loans, (l) => instanceOf.get(l.itemId) ?? '', (l) => l.n);
  const readBy = tally(reads, (r) => r.instanceId, (r) => r.n);

  const used = [...new Set([...loanBy.keys(), ...readBy.keys()])].filter(Boolean);
  const described = await tx.query<{ id: string; title: string; kind: string }>(sql`
    SELECT id, repository.shown_title(tenant_id, id, title) AS title, kind FROM catalog.instance WHERE id = ANY (${used}::uuid[])`);
  const card = new Map(described.map((c) => [c.id, c]));
  const copies = await tx.query<{ kind: string; n: number }>(sql`
    SELECT i.kind, count(*)::int AS n FROM catalog.item t JOIN catalog.instance i ON (i.tenant_id, i.id) = (t.tenant_id, t.instance_id)
     WHERE t.condition = 'normal' GROUP BY 1`);
  const loanKind = tally([...loanBy], ([id]) => card.get(id)?.kind ?? 'other', ([, n]) => n);
  const byKind = copies
    .map(({ kind, n }) => ({ kind, copies: n, loans: loanKind.get(kind) ?? 0, turnover: ratio(loanKind.get(kind) ?? 0, n) }))
    .sort((a, b) => b.copies - a.copies);

  const top = used
    .map((id) => ({ instanceId: id, title: card.get(id)?.title ?? '', loans: loanBy.get(id) ?? 0, reads: readBy.get(id) ?? 0 }))
    .filter((t) => t.loans >= SMALL || t.reads >= SMALL)
    .sort((a, b) => b.loans + b.reads - (a.loans + a.reads) || a.title.localeCompare(b.title, 'vi'))
    .slice(0, TOP)
    .map((t) => ({ ...t, loans: masked(t.loans), reads: masked(t.reads) }));

  const loanMonth = tally(loans, (l) => l.month, (l) => l.n);
  const readMonth = tally(reads, (r) => r.month, (r) => r.n);
  const searchMonth = new Map(searches.map((s) => [s.month, s]));
  const monthly = monthsFrom(from, months).map((month) => ({
    month,
    loans: loanMonth.get(month) ?? 0,
    reads: readMonth.get(month) ?? 0,
    searches: searchMonth.get(month)?.n ?? 0,
    misses: searchMonth.get(month)?.misses ?? 0,
  }));
  const total = sum(monthly, (m) => m.loans);
  const allCopies = sum(copies, (c) => c.n);

  const settings = await loadSettings(tx);
  const usage = await tx.query<{ name: string; count: number }>(sql`
    SELECT name, sum(count)::int AS count FROM analytics.usage_daily WHERE day >= ${from}::date GROUP BY 1 ORDER BY 1`);
  const year = Number(day.slice(0, 4));
  const names = await tx.query<{ code: string; name: string }>(sql`SELECT code, name->>'vi' AS name FROM iam.org_unit`);
  const unitName = new Map(names.map((u) => [u.code, u.name]));

  return {
    months,
    totals: {
      loans: total, reads: sum(monthly, (m) => m.reads), searches: sum(monthly, (m) => m.searches), misses: sum(monthly, (m) => m.misses),
      copies: allCopies, turnover: ratio(total, allCopies),
    },
    monthly,
    byKind,
    top,
    unmet: await unmetSearches(tx, TOP),
    groups: maskGroups(groups),
    usage,
    unused: { months: settings.unusedMonths, ...(await unused(tx, settings.unusedMonths, SAMPLE)) },
    spend: { year, units: (await spendByUnit(tx, year)).map((u) => ({ ...u, name: unitName.get(u.unitCode) ?? u.unitCode })) },
  };
}
