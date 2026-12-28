import type { Database, Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Một trang kết quả theo keyset: next là con trỏ của dòng cuối trang, null khi hết. */
export interface Slice<T, C> {
  readonly rows: T[];
  readonly next: C | null;
}

/** Chữ đầu của khoá sắp xếp: 'a'..'z', '0-9', 'khac' (mọi thứ còn lại), null là không lọc. */
export type Bucket = string | null;
export const BUCKETS = /^(?:[a-z]|0-9|khac)$/;

export interface AuthorEntry { readonly key: string; readonly label: string; readonly count: number }
export interface SubjectEntry { readonly authorityId: string; readonly label: string; readonly count: number }
export interface YearEntry { readonly year: number | null; readonly count: number }
export interface CollectionNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: { readonly vi: string; readonly en?: string };
  /** Tài liệu công khai nằm thẳng trong bộ sưu tập này. */
  readonly count: number;
  /** Kể cả bộ con, mỗi tài liệu đếm một lần. */
  readonly countTotal: number;
}

export type AuthorAfter = readonly [nameKey: string, authorityId: string];
export type TitleAfter = readonly [titleKey: string, id: string];
export type SubjectAfter = readonly [key: string, id: string];
export type DateAfter = readonly [year: number | null, id: string];

/** Khoảng khoá [lo, hi) của một chữ đầu; 'khac' dùng biểu thức chính quy. */
function range(bucket: Bucket): { mode: 'all' | 'range' | 'other'; lo: string; hi: string } {
  if (bucket === null) return { mode: 'all', lo: '', hi: '' };
  if (bucket === 'khac') return { mode: 'other', lo: '', hi: '' };
  if (bucket === '0-9') return { mode: 'range', lo: '0', hi: ':' };
  return { mode: 'range', lo: bucket, hi: String.fromCharCode(bucket.charCodeAt(0) + 1) };
}

const UUID_ZERO = '00000000-0000-0000-0000-000000000000';
const UUID_MAX = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

/**
 * Duyệt kho: danh sách theo tác giả, chủ đề, nhan đề, năm, bộ sưu tập. Chỉ tài liệu công khai, chỉ trả mã
 * và số đếm; thẻ tài liệu do CatalogReader đọc. Mọi trang theo keyset, không OFFSET. Không câu nào nhắc tới
 * tenant_id: RLS lọc theo trường của giao dịch.
 */
export class Browse {
  /** Cây bộ sưu tập đã đếm, giữ ngắn hạn theo trường: đếm gồm bộ con phải quét cả bảng gán (xem docs/dac-ta/repo-chuan-duyet-kho.md, mục đo). */
  private readonly tree = new Map<string, { at: number; nodes: Promise<CollectionNode[]> }>();

  constructor(private readonly db: Database, private readonly treeTtlMs = 30_000) {}

  /**
   * Tác giả (vai trò author) theo khoá tên. Cùng người có authority thì một mục, còn lại gộp theo name_key
   * (bỏ dấu, hoa thường). Dòng chưa có name_key (trước migration chép) chưa hiện.
   */
  authors(bucket: Bucket, after: AuthorAfter | null, limit: number): Promise<Slice<AuthorEntry, AuthorAfter>> {
    const { mode, lo, hi } = range(bucket);
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      const rows = await tx.query<{ nameKey: string; authorityId: string | null; label: string; count: string }>(sql`
        SELECT c.name_key AS "nameKey", c.authority_id AS "authorityId",
               coalesce(min(a.label), min(c.display_name)) AS label, count(DISTINCT c.instance_id) AS count
          FROM catalog.contribution c
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (c.tenant_id, c.instance_id) AND i.visibility = 'public'
          LEFT JOIN catalog.authority a ON (a.tenant_id, a.id) = (c.tenant_id, c.authority_id)
         WHERE c.role = 'author' AND c.name_key IS NOT NULL
           AND (${mode}::text = 'all'
                OR (${mode}::text = 'range' AND c.name_key >= ${lo}::text AND c.name_key < ${hi}::text)
                OR (${mode}::text = 'other' AND c.name_key !~ '^[a-z0-9]'))
           AND (${after?.[0] ?? null}::text IS NULL
                OR (c.name_key, coalesce(c.authority_id::text, '')) > (${after?.[0] ?? null}::text, ${after?.[1] ?? null}::text))
         GROUP BY c.name_key, c.authority_id
         ORDER BY c.name_key, coalesce(c.authority_id::text, '')
         LIMIT ${limit + 1}`);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        rows: page.map((row) => ({
          key: row.authorityId ? `a:${row.authorityId}` : `n:${row.nameKey}`, label: row.label, count: Number(row.count),
        })),
        next: rows.length > limit && last ? ([last.nameKey, last.authorityId ?? ''] as const) : null,
      };
    });
  }

  /** Mã tài liệu của một tác giả: key dạng "a:<authority>" hoặc "n:<name_key>". Mới trước. */
  authorItems(key: string, after: string | null, limit: number): Promise<Slice<string, string>> {
    const authority = key.startsWith('a:') ? key.slice(2) : null;
    const nameKey = key.startsWith('n:') ? key.slice(2) : null;
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(sql`
        SELECT i.id FROM catalog.instance i
         WHERE i.visibility = 'public' AND i.id < ${after ?? UUID_MAX}::uuid
           AND EXISTS (SELECT FROM catalog.contribution c
                        WHERE (c.tenant_id, c.instance_id) = (i.tenant_id, i.id) AND c.role = 'author'
                          AND ((${authority}::uuid IS NOT NULL AND c.authority_id = ${authority}::uuid)
                               OR (${nameKey}::text IS NOT NULL AND c.authority_id IS NULL AND c.name_key = ${nameKey}::text)))
         ORDER BY i.id DESC LIMIT ${limit + 1}`);
      return idsOf(rows, limit);
    });
  }

  /** Tên hiển thị của một tác giả theo khoá "a:..." hoặc "n:..."; null khi không có tài liệu công khai nào. */
  authorLabel(key: string): Promise<string | null> {
    const authority = key.startsWith('a:') ? key.slice(2) : null;
    const nameKey = key.startsWith('n:') ? key.slice(2) : null;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ label: string }>(sql`
        SELECT coalesce(min(a.label), min(c.display_name)) AS label FROM catalog.contribution c
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (c.tenant_id, c.instance_id) AND i.visibility = 'public'
          LEFT JOIN catalog.authority a ON (a.tenant_id, a.id) = (c.tenant_id, c.authority_id)
         WHERE c.role = 'author'
           AND ((${authority}::uuid IS NOT NULL AND c.authority_id = ${authority}::uuid)
                OR (${nameKey}::text IS NOT NULL AND c.authority_id IS NULL AND c.name_key = ${nameKey}::text))`);
      return row?.label ?? null;
    });
  }

  /** Nhãn của một chủ đề; null khi chủ đề không có tài liệu công khai nào. */
  subjectLabel(authorityId: string): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ label: string }>(sql`
        SELECT a.label FROM catalog.authority a
         WHERE a.id = ${authorityId} AND a.kind = 'subject'
           AND EXISTS (SELECT FROM catalog.instance_subject s
                         JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id) AND i.visibility = 'public'
                        WHERE (s.tenant_id, s.authority_id) = (a.tenant_id, a.id))`);
      return row?.label ?? null;
    });
  }

  /** Chủ đề theo nhãn bỏ dấu. Số đếm chỉ tính tài liệu công khai; chủ đề chưa có tài liệu nào thì không hiện. */
  subjects(bucket: Bucket, after: SubjectAfter | null, limit: number): Promise<Slice<SubjectEntry, SubjectAfter>> {
    const { mode, lo, hi } = range(bucket);
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      const rows = await tx.query<{ key: string; authorityId: string; label: string; count: string }>(sql`
        SELECT s.authority_id AS "authorityId", a.label, catalog.title_key(a.label) AS key, count(*) AS count
          FROM catalog.instance_subject s
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id) AND i.visibility = 'public'
          JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
         GROUP BY s.authority_id, a.label
        HAVING (${mode}::text = 'all'
                OR (${mode}::text = 'range' AND catalog.title_key(a.label) >= ${lo}::text COLLATE "C" AND catalog.title_key(a.label) < ${hi}::text COLLATE "C")
                OR (${mode}::text = 'other' AND catalog.title_key(a.label) !~ '^[a-z0-9]'))
           AND (${after?.[0] ?? null}::text IS NULL
                OR (catalog.title_key(a.label) COLLATE "C", s.authority_id::text) > (${after?.[0] ?? null}::text COLLATE "C", ${after?.[1] ?? null}::text))
         ORDER BY catalog.title_key(a.label) COLLATE "C", s.authority_id::text
         LIMIT ${limit + 1}`);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        rows: page.map(({ authorityId, label, count }) => ({ authorityId, label, count: Number(count) })),
        next: rows.length > limit && last ? ([last.key, last.authorityId] as const) : null,
      };
    });
  }

  subjectItems(authorityId: string, after: string | null, limit: number): Promise<Slice<string, string>> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(sql`
        SELECT i.id FROM catalog.instance_subject s
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id) AND i.visibility = 'public'
         WHERE s.authority_id = ${authorityId} AND s.instance_id < ${after ?? UUID_MAX}::uuid
         ORDER BY s.instance_id DESC LIMIT ${limit + 1}`);
      return idsOf(rows, limit);
    });
  }

  /** Mã tài liệu theo khoá nhan đề. */
  titles(bucket: Bucket, after: TitleAfter | null, limit: number): Promise<Slice<string, TitleAfter>> {
    const { mode, lo, hi } = range(bucket);
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      const rows = await tx.query<{ id: string; titleKey: string }>(sql`
        SELECT id, title_key AS "titleKey" FROM catalog.instance
         WHERE visibility = 'public' AND title_key IS NOT NULL
           AND (${mode}::text = 'all'
                OR (${mode}::text = 'range' AND title_key >= ${lo}::text AND title_key < ${hi}::text)
                OR (${mode}::text = 'other' AND title_key !~ '^[a-z0-9]'))
           AND (${after?.[0] ?? null}::text IS NULL OR (title_key, id) > (${after?.[0] ?? null}::text, ${after?.[1] ?? UUID_ZERO}::uuid))
         ORDER BY title_key, id LIMIT ${limit + 1}`);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return { rows: page.map(({ id }) => id), next: rows.length > limit && last ? ([last.titleKey, last.id] as const) : null };
    });
  }

  /** Năm xuất bản, mới trước; "không rõ năm" (year = null) cuối cùng. */
  years(): Promise<YearEntry[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ year: number | null; count: string }>(sql`
        SELECT published_year AS year, count(*) AS count FROM catalog.instance
         WHERE visibility = 'public' GROUP BY published_year ORDER BY published_year DESC NULLS LAST`);
      return rows.map(({ year, count }) => ({ year, count: Number(count) }));
    });
  }

  /**
   * Mã tài liệu theo năm xuất bản (mới trước, không rõ năm cuối), rồi mã mới trước. year: số = đúng năm đó,
   * null = không rõ năm, undefined = mọi năm.
   */
  dates(year: number | null | undefined, after: DateAfter | null, limit: number): Promise<Slice<string, DateAfter>> {
    const filter = year === undefined ? 'all' : year === null ? 'unknown' : 'year';
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      // Điểm bắt đầu: (năm, mã) lớn hơn con trỏ theo thứ tự "năm giảm dần, không rõ cuối; mã giảm dần".
      const rows = await tx.query<{ id: string; year: number | null }>(sql`
        SELECT id, published_year AS year FROM catalog.instance
         WHERE visibility = 'public'
           AND (${filter}::text = 'all' OR (${filter}::text = 'unknown' AND published_year IS NULL)
                OR (${filter}::text = 'year' AND published_year = ${year ?? null}::smallint))
           AND (${after === null}::boolean
                OR (${after?.[0] ?? null}::smallint IS NOT NULL
                    AND (published_year IS NULL OR published_year < ${after?.[0] ?? null}::smallint
                         OR (published_year = ${after?.[0] ?? null}::smallint AND id < ${after?.[1] ?? UUID_MAX}::uuid)))
                OR (${after?.[0] ?? null}::smallint IS NULL AND published_year IS NULL AND id < ${after?.[1] ?? UUID_MAX}::uuid))
         ORDER BY published_year DESC NULLS LAST, id DESC LIMIT ${limit + 1}`);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return { rows: page.map(({ id }) => id), next: rows.length > limit && last ? ([last.year, last.id] as const) : null };
    });
  }

  /** Mọi bộ sưu tập của trường, kèm số tài liệu công khai trực tiếp và gồm bộ con. Ít nên không phân trang. */
  collections(): Promise<CollectionNode[]> {
    return this.db.transaction(async (tx) => {
      const kept = this.tree.get(tx.tenantId);
      if (kept && Date.now() - kept.at < this.treeTtlMs) return kept.nodes;
      const nodes = this.countCollections(tx);
      this.tree.set(tx.tenantId, { at: Date.now(), nodes });
      nodes.catch(() => this.tree.delete(tx.tenantId)); // lỗi thì không giữ
      return nodes;
    });
  }

  private async countCollections(tx: Tx): Promise<CollectionNode[]> {
    {
      await tx.query(sql`SELECT set_config('statement_timeout', '10000', true)`);
      const rows = await tx.query<{
        id: string; parentId: string | null; code: string; name: CollectionNode['name']; count: string; countTotal: string;
      }>(sql`
        WITH RECURSIVE tree (root, id) AS (
          SELECT id, id FROM catalog.collection
          UNION ALL
          SELECT t.root, c.id FROM tree t JOIN catalog.collection c ON c.parent_id = t.id),
        placed AS MATERIALIZED (       -- một lượt qua bảng gán, dùng cho cả hai số đếm
          SELECT m.collection_id, m.instance_id FROM catalog.instance_collection m
            JOIN catalog.instance i ON (i.tenant_id, i.id) = (m.tenant_id, m.instance_id) AND i.visibility = 'public')
        SELECT c.id, c.parent_id AS "parentId", c.code, c.name,
               coalesce(d.count, 0) AS count, coalesce(t.total, 0) AS "countTotal"
          FROM catalog.collection c
          LEFT JOIN (SELECT collection_id, count(*) AS count FROM placed GROUP BY collection_id) d ON d.collection_id = c.id
          LEFT JOIN (SELECT tree.root, count(DISTINCT placed.instance_id) AS total
                       FROM tree JOIN placed ON placed.collection_id = tree.id GROUP BY tree.root) t ON t.root = c.id
         ORDER BY c.code`);
      return rows.map((row) => ({ ...row, count: Number(row.count), countTotal: Number(row.countTotal) }));
    }
  }

  /** Mã tài liệu công khai nằm trong một trong các bộ sưu tập đã cho (chính nó và bộ con), mới trước. */
  collectionItems(collectionIds: readonly string[], after: string | null, limit: number): Promise<Slice<string, string>> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      const rows = await tx.query<{ id: string }>(sql`
        SELECT i.id FROM catalog.instance i
         WHERE i.visibility = 'public' AND i.id < ${after ?? UUID_MAX}::uuid
           AND i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id = ANY (${collectionIds}::uuid[]))
         ORDER BY i.id DESC LIMIT ${limit + 1}`);
      return idsOf(rows, limit);
    });
  }
}

function idsOf(rows: { id: string }[], limit: number): Slice<string, string> {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { rows: page.map(({ id }) => id), next: rows.length > limit && last ? last.id : null };
}
