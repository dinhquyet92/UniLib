import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { addMonths, firstDay, lastDay, type Month, monthList } from '../months.js';
import { type Exception, exception } from './exceptions.js';
import { DATA_TYPES, type Metric, metricsOf, type ReportKey, type ReportRequest, UNKNOWN_TYPE } from './request.js';

export const PLATFORM = 'UniLib';
/** Data_Type có trong Title Report; còn lại (Article, Dataset, ảnh, âm thanh) là mục lẻ, chỉ ở IR. */
const TITLES = new Set(['Book', 'Journal', 'Thesis_or_Dissertation', 'Other', UNKNOWN_TYPE]);

export interface Performance {
  readonly dataType: string;
  /** Mỗi số đo một số cho mỗi tháng của báo cáo; số đo toàn 0 thì không có mặt. */
  readonly counts: ReadonlyMap<Metric, readonly number[]>;
}
export interface Entry {
  /** Nhan đề, tên bộ sưu tập hoặc tên nền tảng. Rỗng: không còn được công bố. */
  readonly name: string;
  readonly publisher: string;
  readonly ids: Readonly<Partial<Record<'DOI' | 'Proprietary' | 'ISBN' | 'Online_ISSN' | 'URI', string>>>;
  readonly performance: readonly Performance[];
}
export interface Report {
  readonly key: ReportKey;
  readonly request: ReportRequest;
  readonly months: readonly Month[];
  readonly metrics: readonly Metric[];
  readonly institution: { readonly name: string; readonly id: string };
  readonly created: Date;
  readonly exceptions: readonly Exception[];
  readonly entries: readonly Entry[];
}

export interface Coverage {
  /** Tháng đầu có số liệu; null: chưa có. */
  readonly first: Month | null;
  /** Tháng gần nhất đã gom trọn; null: việc nền chưa chạy. */
  readonly last: Month | null;
  /** Ngày bắt đầu đếm cách mới; trước đó chỉ có lượt mở đọc trên trang. */
  readonly since: string | null;
}

export async function coverage(tx: Tx): Promise<Coverage> {
  // Tháng trọn khi lần gom sau cùng đã qua đầu tháng sau hơn một giờ (API có thể ghi trễ).
  const [row] = await tx.query<{ first: string | null; at: string | null; since: string | null }>(sql`
    SELECT to_char(least((SELECT min(day) FROM analytics.item_usage_daily), (SELECT min(day) FROM analytics.reading_daily)), 'YYYY-MM') AS first,
           to_char((SELECT rolled_at - interval '1 hour' FROM analytics.setting_counter) AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') AS at,
           (SELECT counter_since FROM analytics.setting_counter)::text AS since`);
  return { first: row!.first, last: row!.at && addMonths(row!.at, -1), since: row!.since };
}

export async function institution(tx: Tx): Promise<Report['institution']> {
  const [tenant] = await tx.query<{ name: string; slug: string }>(sql`SELECT name, slug FROM tenancy.my_tenant`);
  const [brand] = await tx.query<{ name: string | null }>(sql`SELECT school_name->>'vi' AS name FROM platform.brand WHERE status = 'published'`);
  return { name: brand?.name ?? tenant!.name, id: tenant!.slug };
}

interface Used {
  readonly id: string;
  readonly month: Month;
  readonly ti: number;
  readonly ui: number;
  readonly tr: number;
  readonly ur: number;
}
interface Known {
  readonly id: string;
  readonly kind: string;
  readonly title: string | null;
  readonly publisher: string | null;
}
type Counts = Map<Metric, number[]>;

function byId<T extends { readonly id: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.id, [...(groups.get(row.id) ?? []), row]);
  return groups;
}

/** Một cấu trúc chung cho bốn báo cáo; format.ts xuất ra JSON và TSV. `wholeMonths`: bỏ tháng chưa gom trọn (SUSHI). */
export async function buildReport(tx: Tx, key: ReportKey, request: ReportRequest, { wholeMonths, now = new Date() }: { wholeMonths: boolean; now?: Date }): Promise<Report> {
  const months = monthList(request.from, request.to);
  const metrics = metricsOf(key).filter((metric) => request.metrics?.includes(metric) ?? true);
  const cover = await coverage(tx);
  const waiting = months.filter((month) => !cover.last || month > cover.last);
  const exceptions = [...request.notes];
  const school = await institution(tx);
  const end = wholeMonths && waiting.length ? addMonths(waiting[0]!, -1) : request.to;

  const used = end < request.from ? [] : await tx.query<Used & Record<string, unknown>>(sql`
    SELECT instance_id AS id, to_char(day, 'YYYY-MM') AS month, sum(ti)::int AS ti, sum(ui)::int AS ui, sum(tr)::int AS tr, sum(ur)::int AS ur
      FROM (SELECT day, instance_id, total_investigations AS ti, unique_investigations AS ui, total_requests AS tr, unique_requests AS ur
              FROM analytics.item_usage_daily WHERE day BETWEEN ${firstDay(request.from)}::date AND ${lastDay(end)}::date
            UNION ALL
            SELECT day, instance_id, 0, 0, requests, unique_requests
              FROM analytics.reading_daily WHERE day BETWEEN ${firstDay(request.from)}::date AND ${lastDay(end)}::date
               AND day < coalesce((SELECT counter_since FROM analytics.setting_counter), 'infinity')) u
     GROUP BY 1, 2`);
  const ids = [...new Set(used.map(({ id }) => id))];
  // Nhan đề của tài liệu không công bố không đi ra ngoài; số lượt thì vẫn tính.
  const known = new Map((await tx.query<Known & Record<string, unknown>>(sql`
    SELECT id, kind, CASE WHEN visibility = 'public' THEN title END AS title, CASE WHEN visibility = 'public' THEN publisher END AS publisher
      FROM catalog.instance WHERE id = ANY (${ids}::uuid[])`)).map((row) => [row.id, row]));
  const typeOf = (id: string) => {
    const kind = known.get(id)?.kind;
    return kind === undefined ? UNKNOWN_TYPE : DATA_TYPES[kind] ?? 'Other';
  };
  const at = new Map(months.map((month, i) => [month, i]));
  const add = (counts: Counts, row: Used) => {
    const book = typeOf(row.id) === 'Book';
    const values: Record<Metric, number> = {
      Total_Item_Investigations: row.ti, Total_Item_Requests: row.tr, Unique_Item_Investigations: row.ui, Unique_Item_Requests: row.ur,
      Unique_Title_Investigations: book ? row.ui : 0, Unique_Title_Requests: book ? row.ur : 0,
    };
    for (const metric of metrics) {
      if (!values[metric]) continue;
      const line = counts.get(metric) ?? months.map(() => 0);
      line[at.get(row.month)!]! += values[metric];
      counts.set(metric, line);
    }
  };
  const wanted = used.filter(({ id }) => request.dataTypes?.includes(typeOf(id)) ?? true);
  /** Gom theo khoá của dòng rồi theo Data_Type. */
  const gather = (keysOf: (id: string) => readonly string[]) => {
    const groups = new Map<string, Map<string, Counts>>();
    for (const row of wanted) {
      for (const group of keysOf(row.id)) {
        const types = groups.get(group) ?? new Map<string, Counts>();
        const counts = types.get(typeOf(row.id)) ?? new Map<Metric, number[]>();
        add(counts, row);
        if (counts.size) groups.set(group, types.set(typeOf(row.id), counts));
      }
    }
    return new Map([...groups].map(([group, types]): [string, Performance[]] => [
      group, [...types].sort(([a], [b]) => a.localeCompare(b)).map(([dataType, counts]) => ({
        dataType, counts: new Map(metrics.flatMap((metric): [Metric, number[]][] => (counts.has(metric) ? [[metric, counts.get(metric)!]] : []))),
      })),
    ]));
  };

  let entries: Entry[];
  if (key === 'pr') {
    entries = [...gather(() => ['all']).values()].map((performance) => ({ name: PLATFORM, publisher: '', ids: {}, performance }));
  } else if (key === 'dr') {
    // Một tài liệu ở nhiều bộ sưu tập thì tính cho từng bộ; không ở bộ nào thì chỉ có ở PR và IR.
    const places = await tx.query<{ id: string; collection: string; name: string | null; code: string }>(sql`
      SELECT x.instance_id AS id, c.id AS collection, c.name->>'vi' AS name, c.code
        FROM catalog.instance_collection x JOIN catalog.collection c ON (c.tenant_id, c.id) = (x.tenant_id, x.collection_id)
       WHERE x.instance_id = ANY (${ids}::uuid[])`);
    const placesOf = byId(places);
    const nameOf = new Map(places.map(({ collection, name, code }) => [collection, name ?? code]));
    entries = [...gather((id) => (placesOf.get(id) ?? []).map(({ collection }) => collection))].map(([id, performance]) => ({
      name: nameOf.get(id)!, publisher: school.name, ids: { Proprietary: `${PLATFORM}:${id}` }, performance,
    }));
  } else {
    const groups = gather((id) => (key === 'ir' || TITLES.has(typeOf(id)) ? [id] : []));
    const shown = [...groups.keys()].filter((id) => known.get(id)?.title);
    const identifiers = byId(await tx.query<{ id: string; scheme: string; value: string }>(sql`
      SELECT instance_id AS id, scheme, min(value) AS value FROM catalog.identifier
       WHERE instance_id = ANY (${shown}::uuid[]) AND scheme IN ('doi', 'isbn', 'issn', 'handle') GROUP BY 1, 2`));
    entries = [...groups].map(([id, performance]) => {
      const own = new Map((identifiers.get(id) ?? []).map(({ scheme, value }) => [scheme, value]));
      const item = known.get(id);
      return {
        name: item?.title ?? '', publisher: item?.title ? item.publisher ?? school.name : '', performance,
        ids: {
          ...(own.has('doi') && { DOI: own.get('doi')! }),
          Proprietary: `${PLATFORM}:${id}`,
          ...(own.has('isbn') && { ISBN: own.get('isbn')! }),
          ...(own.has('issn') && { Online_ISSN: own.get('issn')! }),
          ...(own.has('handle') && { URI: `https://hdl.handle.net/${own.get('handle')!}` }),
        },
      };
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'vi') || (a.ids.Proprietary ?? '').localeCompare(b.ids.Proprietary ?? ''));

  if (waiting.length) exceptions.push(exception(3031, waiting.join('|')));
  if (cover.first && request.from < cover.first) exceptions.push(exception(3032, `Available from ${cover.first}`));
  if (entries.length === 0 && waiting.length < months.length) exceptions.push(exception(3030));
  const partial = await gaps(tx, request.from, end, cover);
  if (partial) exceptions.push(exception(3040, partial));
  exceptions.sort((a, b) => a.Code - b.Code);
  return { key, request, months, metrics, institution: school, created: now, exceptions, entries };
}

/** Vì sao số trong kỳ thấp hơn thật; null: đủ. */
async function gaps(tx: Tx, from: Month, to: Month, { since }: Coverage): Promise<string | null> {
  if (to < from) return null;
  const [row] = await tx.query<{ old: boolean; lost: number }>(sql`
    SELECT EXISTS (SELECT FROM analytics.reading_daily WHERE day BETWEEN ${firstDay(from)}::date AND ${lastDay(to)}::date
                      AND day < coalesce(${since}::date, 'infinity')) AS old,
           (SELECT coalesce(sum(dropped), 0)::int FROM analytics.usage_excluded_daily WHERE day BETWEEN ${firstDay(from)}::date AND ${lastDay(to)}::date) AS lost`);
  return [
    row!.old && `Before ${since ?? 'the first processing run'}: online reading only, no investigations, robots not removed`,
    row!.lost > 0 && `${row!.lost} events were not recorded`,
  ].filter(Boolean).join('; ') || null;
}
