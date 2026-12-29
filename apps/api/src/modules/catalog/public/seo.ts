import type { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Số URL mỗi tệp sitemap (docs/dac-ta/repo-chuan.md, mục 3.4). Chuẩn cho tới 50.000; chọn 10.000 để mỗi tệp nhẹ. */
export const SITEMAP_SIZE = 10_000;
export const FEED_SIZE = 50;

export interface SitemapEntry { readonly id: string; readonly title: string; readonly updatedAt: string }
export interface FeedEntry { readonly id: string; readonly publishedAt: string; readonly updatedAt: string }

/**
 * Danh sách tài liệu công khai cho sitemap và feed. Chỉ mã, nhan đề và ngày; mọi tài liệu phải `visibility = 'public'`
 * nên tài liệu đã gỡ không bao giờ có mặt. Không câu nào nhắc tới tenant_id: RLS lọc theo trường của giao dịch.
 */
export class Seo {
  constructor(private readonly db: Database) {}

  /** Trong các mã này, mã nào còn công khai. Để lọc danh sách đang nhớ tạm: tài liệu bị ẩn phải biến mất ngay. */
  async stillPublic(ids: readonly string[]): Promise<Set<string>> {
    const rows = await this.db.transaction((tx) => tx.query<{ id: string }>(sql`
      SELECT id FROM catalog.instance WHERE id = ANY (${ids}::uuid[]) AND visibility = 'public'`));
    return new Set(rows.map(({ id }) => id));
  }

  /** Số tài liệu công khai và lần sửa gần nhất của chúng. */
  summary(): Promise<{ total: number; updatedAt: string | null }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ total: string; updatedAt: string | null }>(sql`
        SELECT count(*) AS total, to_char(max(updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "updatedAt"
          FROM catalog.instance WHERE visibility = 'public'`);
      return { total: Number(row?.total ?? 0), updatedAt: row?.updatedAt ?? null };
    });
  }

  /**
   * Tệp thứ n (từ 0): các tài liệu công khai xếp theo id (UUIDv7, nên tài liệu mới vào tệp cuối), mỗi tệp SITEMAP_SIZE dòng.
   * Mốc đầu tệp lấy bằng một lần đọc chỉ mục, rồi đọc tệp bằng keyset.
   */
  sitemap(n: number): Promise<SitemapEntry[]> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '5000', true)`);
      const [start] = n === 0 ? [] : await tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.instance WHERE visibility = 'public' ORDER BY id OFFSET ${n * SITEMAP_SIZE - 1} LIMIT 1`);
      if (n > 0 && !start) return [];
      return tx.query<SitemapEntry>(sql`
        SELECT id, title, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "updatedAt"
          FROM catalog.instance
         WHERE visibility = 'public' AND (${start?.id ?? null}::uuid IS NULL OR id > ${start?.id ?? null}::uuid)
         ORDER BY id LIMIT ${SITEMAP_SIZE}`);
    });
  }

  /** null: không có bộ sưu tập này. */
  collection(id: string): Promise<{ id: string; name: { vi?: string } } | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string; name: { vi?: string } }>(sql`SELECT id, name FROM catalog.collection WHERE id = ${id}::uuid`);
      return row ?? null;
    });
  }

  /** Mới công bố nhất, gồm tài liệu của bộ sưu tập con khi có `collection`. */
  newest(collection: string | null): Promise<FeedEntry[]> {
    return this.db.transaction((tx) =>
      tx.query<FeedEntry>(sql`
        WITH RECURSIVE tree AS (
          SELECT id FROM catalog.collection WHERE id = ${collection}::uuid
          UNION
          SELECT c.id FROM catalog.collection c JOIN tree ON c.parent_id = tree.id
        )
        SELECT i.id, to_char(first_public_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "publishedAt",
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "updatedAt"
          FROM catalog.instance i
         WHERE i.visibility = 'public'
           AND (${collection}::uuid IS NULL
                OR i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id IN (SELECT id FROM tree)))
         ORDER BY i.first_public_at DESC, i.id DESC LIMIT ${FEED_SIZE}`),
    );
  }
}
