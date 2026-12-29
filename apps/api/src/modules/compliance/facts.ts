import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { spendByUnit } from '../acquisition/public/spend.js';
import { SMALL } from '../analytics/public/report-kit.js';
import { type CourseCoverage, courseCoverage } from '../course/public/coverage.js';
import { studentsBetween } from '../course/public/students.js';
import { type Facility, listFacilities } from './facilities.js';

/**
 * Số liệu thô của một năm. Như analytics, module này chỉ ĐỌC bảng của module khác và mỗi câu lệnh chỉ đọc một schema. null luôn là
 * "chưa có số liệu", không bao giờ đổi thành 0.
 */
export interface Facts {
  readonly year: number;
  /** Ngày xem, giờ Việt Nam. */
  readonly today: string;
  /** Ngày cuối của kỳ: hết năm, hoặc hôm nay nếu năm chưa hết. */
  readonly until: string;
  /** null: không có lớp nào trong năm, hoặc dưới 5 người nên không hiện. */
  readonly learners: number | null;
  readonly learnersHidden: boolean;
  readonly courses: readonly CourseCoverage[];
  readonly facilities: readonly Facility[];
  /** null: chưa đánh dấu bộ sưu tập nội sinh nào. */
  readonly internal: { readonly titles: number; readonly digital: number } | null;
  readonly loans: number;
  /** Mở đọc và tải về. null: trong năm chưa có ngày nào được đếm. */
  readonly online: number | null;
  /** Ngày bắt đầu đếm cả lượt tải (đợt B). null: chưa đếm. */
  readonly downloadsSince: string | null;
  readonly holdings: { readonly titles: number; readonly copies: number; readonly digitalTitles: number; readonly theses: number };
  readonly people: readonly { readonly kind: string; readonly count: number }[];
  /** Tiền mua đã nhận trong năm, đồng. null: chưa có đề nghị mua nào trong hệ thống năm đó. */
  readonly spent: number | null;
}

export async function gather(tx: Tx, year: number): Promise<Facts> {
  const now = today();
  const [from, end] = [`${year}-01-01`, `${year}-12-31`];
  const until = end < now ? end : now;
  const students = await studentsBetween(tx, from, until);
  const [loans] = await tx.query<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM circulation.loan
     WHERE checked_out_at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
       AND checked_out_at < (${until}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'`);
  const online = await onlineUse(tx, from, until);
  const [held] = await tx.query<{ titles: number; copies: number }>(sql`
    SELECT count(DISTINCT instance_id)::int AS titles, count(*)::int AS copies FROM catalog.item WHERE condition = 'normal'`);
  const [theses] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM catalog.instance WHERE kind = 'thesis' AND visibility = 'public'`);
  const digital = await digitalInstances(tx, null);
  const people = await tx.query<{ kind: string; count: number }>(sql`
    SELECT a.kind, count(DISTINCT a.person_id)::int AS count FROM iam.affiliation a WHERE a.valid @> ${until}::date GROUP BY 1 ORDER BY 1`);
  const units = await spendByUnit(tx, year);
  return {
    year, today: now, until,
    learners: students >= SMALL ? students : null, learnersHidden: students > 0 && students < SMALL,
    courses: await courseCoverage(tx, now),
    facilities: await listFacilities(tx, year),
    internal: await internalWorks(tx),
    loans: loans!.n, ...online,
    holdings: { ...held!, digitalTitles: digital.size, theses: theses!.n },
    people,
    spent: units.length ? units.reduce((sum, unit) => sum + unit.spent, 0) : null,
  };
}

/** Biểu ghi có tệp đọc đã quét sạch. ids null: cả trường. */
async function digitalInstances(tx: Tx, ids: readonly string[] | null): Promise<Set<string>> {
  const rows = await tx.query<{ id: string }>(sql`
    SELECT DISTINCT o.instance_id AS id FROM repository.digital_object o
      JOIN repository.file f ON (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role IN ('reading','hls') AND f.scan_status = 'clean'
     WHERE ${ids}::uuid[] IS NULL OR o.instance_id = ANY (${ids}::uuid[])`);
  return new Set(rows.map(({ id }) => id));
}

/** Tài liệu trong các bộ sưu tập nội sinh và bộ con. Bài đang nộp, đang duyệt và biểu ghi đã gỡ thì chưa tính. */
async function internalWorks(tx: Tx): Promise<Facts['internal']> {
  const marked = (await tx.query<{ id: string }>(sql`SELECT collection_id AS id FROM compliance.internal_collection`)).map(({ id }) => id);
  if (!marked.length) return null;
  const pending = (await tx.query<{ id: string }>(sql`
    SELECT instance_id AS id FROM repository.submission WHERE instance_id IS NOT NULL AND state <> 'published'`)).map(({ id }) => id);
  const works = (await tx.query<{ id: string }>(sql`
    WITH RECURSIVE tree AS (
      SELECT id FROM catalog.collection WHERE id = ANY (${marked}::uuid[])
      UNION SELECT c.id FROM catalog.collection c JOIN tree t ON c.parent_id = t.id)
    SELECT DISTINCT i.id FROM catalog.instance i JOIN catalog.instance_collection m ON (m.tenant_id, m.instance_id) = (i.tenant_id, i.id)
     WHERE m.collection_id IN (SELECT id FROM tree) AND i.visibility <> 'withdrawn' AND i.id <> ALL (${pending}::uuid[])`)).map(({ id }) => id);
  return { titles: works.length, digital: (await digitalInstances(tx, works)).size };
}

/**
 * Từ ngày đếm theo COUNTER thì lấy lượt mở đọc và tải đã lọc robot (analytics.item_usage_daily); trước ngày đó chỉ có lượt mở đọc
 * (analytics.reading_daily). Hai nguồn không chồng ngày nên không đếm hai lần.
 */
async function onlineUse(tx: Tx, from: string, until: string): Promise<Pick<Facts, 'online' | 'downloadsSince'>> {
  const [row] = await tx.query<{ since: string | null; before: number | null; after: number | null }>(sql`
    WITH mark AS (SELECT (SELECT counter_since FROM analytics.setting_counter) AS since)
    SELECT since::text,
           (SELECT sum(requests)::int FROM analytics.reading_daily WHERE day BETWEEN ${from}::date AND ${until}::date AND (since IS NULL OR day < since)) AS before,
           (SELECT sum(total_requests)::int FROM analytics.item_usage_daily WHERE day BETWEEN ${from}::date AND ${until}::date AND day >= since) AS after
      FROM mark`);
  const { since, before, after } = row!;
  const counting = since !== null && since <= until;
  return { online: before === null && after === null && !counting ? null : (before ?? 0) + (after ?? 0), downloadsSince: since };
}
