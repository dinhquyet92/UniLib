import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { type Cell, tsv } from './table.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATA_TYPES: Record<string, string> = {
  thesis: 'Thesis_or_Dissertation', book: 'Book', textbook: 'Book', article: 'Article', journal: 'Journal',
  dataset: 'Dataset', audio: 'Sound', video: 'Audiovisual', map: 'Image',
};
const METRICS = [['Total_Item_Requests', 'requests'], ['Unique_Item_Requests', 'uniques']] as const;

interface Item {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly publisher: string | null;
  readonly year: number | null;
  readonly authors: string[];
  readonly doi: string | null;
  readonly isbn: string | null;
  readonly issn: string | null;
  readonly handle: string | null;
}

/** Item Report (IR) của COUNTER 5.1 dạng tab, cho tài liệu do trường phát hành (docs/dac-ta/analytics.md, mục 6). */
export async function itemReport(tx: Tx, year: number, now = new Date()): Promise<string> {
  const day = today(now);
  const last = year < Number(day.slice(0, 4)) ? `${year}-12-31` : day;
  const usage = await tx.query<{ instanceId: string; objectId: string; month: number; requests: number; uniques: number }>(sql`
    SELECT instance_id AS "instanceId", digital_object_id AS "objectId", extract(month FROM day)::int AS month,
           sum(requests)::int AS requests, sum(unique_requests)::int AS uniques
      FROM analytics.reading_daily WHERE day >= make_date(${year}, 1, 1) AND day <= ${last}::date GROUP BY 1, 2, 3`);
  const used = [...new Set(usage.map((u) => u.instanceId))];

  const submitted = await tx.query<{ id: string }>(sql`
    SELECT instance_id AS id FROM repository.submission WHERE instance_id = ANY (${used}::uuid[])`);
  const granted = await tx.query<{ id: string }>(sql`
    SELECT p.digital_object_id AS id FROM access.policy p JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
     WHERE l.basis = 'author_grant' AND p.digital_object_id = ANY (${usage.map((u) => u.objectId)}::uuid[])`);
  const grantedObjects = new Set(granted.map((r) => r.id));
  const own = [...submitted.map((r) => r.id), ...usage.filter((u) => grantedObjects.has(u.objectId)).map((u) => u.instanceId)];

  const items = await tx.query<Item & Record<string, unknown>>(sql`
    SELECT i.id, i.title, i.kind, i.publisher, i.published_year AS year,
           ARRAY(SELECT display_name FROM catalog.contribution c WHERE c.instance_id = i.id AND c.role = 'author' ORDER BY position) AS authors,
           (SELECT min(value) FROM catalog.identifier d WHERE d.instance_id = i.id AND d.scheme = 'doi') AS doi,
           (SELECT min(value) FROM catalog.identifier d WHERE d.instance_id = i.id AND d.scheme = 'isbn') AS isbn,
           (SELECT min(value) FROM catalog.identifier d WHERE d.instance_id = i.id AND d.scheme = 'issn') AS issn,
           (SELECT min(value) FROM catalog.identifier d WHERE d.instance_id = i.id AND d.scheme = 'handle') AS handle
      FROM catalog.instance i
     WHERE i.id = ANY (${used}::uuid[]) AND (i.kind = 'thesis' OR i.id = ANY (${own}::uuid[])) AND i.id NOT IN (SELECT repository.hidden_instances())
     ORDER BY i.title, i.id`);
  const [tenant] = await tx.query<{ name: string; slug: string }>(sql`SELECT name, slug FROM tenancy.my_tenant`);
  const [brand] = await tx.query<{ name: string | null }>(sql`SELECT school_name->>'vi' AS name FROM platform.brand WHERE status = 'published'`);
  const school = brand?.name ?? tenant!.name;

  const count = Number(last.slice(5, 7));
  const columns = Array.from({ length: count }, (_, i) => i + 1);
  const head: Cell[][] = [
    ['Report_Name', 'Item Report'], ['Report_ID', 'IR'], ['Release', '5.1'], ['Institution_Name', school],
    ['Institution_ID', `UniLib:${tenant!.slug}`], ['Metric_Types', METRICS.map(([name]) => name).join('; ')],
    ['Report_Filters', ''], ['Report_Attributes', 'Attributes_To_Show=Authors|YOP'], ['Exceptions', ''],
    ['Reporting_Period', `Begin_Date=${year}-01-01; End_Date=${last}`],
    ['Created', now.toISOString().replace(/\.\d+Z$/, 'Z')], ['Created_By', 'UniLib'], ['Registry_Record', ''], [],
    [
      'Item', 'Publisher', 'Publisher_ID', 'Platform', 'Authors', 'DOI', 'Proprietary_ID', 'ISBN', 'Print_ISSN', 'Online_ISSN', 'URI',
      'Data_Type', 'YOP', 'Metric_Type', 'Reporting_Period_Total', ...columns.map((m) => `${MONTHS[m - 1]}-${year}`),
    ],
  ];
  const byInstance = new Map<string, typeof usage>();
  for (const row of usage) byInstance.set(row.instanceId, [...(byInstance.get(row.instanceId) ?? []), row]);
  const body = items.flatMap((item) => METRICS.map(([metric, field]): Cell[] => {
    const rows = byInstance.get(item.id) ?? [];
    const monthly = columns.map((m) => rows.reduce((n, u) => n + (u.month === m ? u[field] : 0), 0));
    return [
      item.title, item.publisher ?? school, '', 'UniLib', item.authors.join('; '), item.doi, `UniLib:${item.id}`, item.isbn, '', item.issn,
      item.handle && `hdl:${item.handle}`, DATA_TYPES[item.kind] ?? 'Other', item.year, metric,
      monthly.reduce((n, v) => n + v, 0), ...monthly,
    ];
  }));
  return tsv([...head, ...body]);
}
