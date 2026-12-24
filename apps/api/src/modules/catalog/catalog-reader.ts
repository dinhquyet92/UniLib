import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { Scope } from './public-records.js';

export type InstanceKind =
  | 'book' | 'textbook' | 'thesis' | 'article' | 'journal' | 'dataset' | 'audio' | 'video' | 'map' | 'learning_object' | 'learning_resource' | 'other';

export interface InstanceCard {
  readonly id: string;
  readonly kind: InstanceKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publishedYear: number | null;
  readonly abstract: Record<string, string> | null;
  readonly authors: string[];
}

export interface IndexableInstance extends InstanceCard {
  readonly subjects: string[];
  readonly identifiers: string[];
  readonly publicSince: string;
  readonly collections: string[];
  readonly orgUnit: string | null;
}

/** Đọc danh mục. Không câu nào nhắc tới tenant_id: RLS lọc theo trường của giao dịch. */
@Injectable()
export class CatalogReader {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Đúng thứ tự của ids; mã không còn công bố thì bỏ qua. */
  async cards(ids: readonly string[]): Promise<InstanceCard[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.transaction((tx) =>
      tx.query<InstanceCard>(sql`
        SELECT id, kind, title, subtitle, language, published_year AS "publishedYear", abstract,
               ARRAY(SELECT display_name FROM catalog.contribution c
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND c.role = 'author'
                      ORDER BY position) AS authors
          FROM catalog.instance i WHERE id = ANY(${ids}::uuid[]) AND visibility = 'public'`),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** Dữ liệu để lập chỉ mục. Tác giả gồm cả người hướng dẫn, kèm các cách viết khác của tên. */
  indexable(ids: readonly string[]): Promise<IndexableInstance[]> {
    return this.db.transaction((tx) =>
      tx.query<IndexableInstance>(sql`
        SELECT id, kind, title, subtitle, language, published_year AS "publishedYear", abstract,
               first_public_at::text AS "publicSince", org_unit AS "orgUnit",
               ARRAY(SELECT DISTINCT n FROM catalog.contribution c
                       LEFT JOIN catalog.authority a ON (a.tenant_id, a.id) = (c.tenant_id, c.authority_id),
                       unnest(ARRAY[c.display_name, a.label] || a.variants) n
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND n IS NOT NULL) AS authors,
               ARRAY(SELECT DISTINCT n FROM catalog.instance_subject s
                       JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id),
                       unnest(a.label || a.variants) n
                      WHERE s.tenant_id = i.tenant_id AND s.instance_id = i.id) AS subjects,
               ARRAY(SELECT value FROM catalog.identifier d
                      WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id) AS identifiers,
               ARRAY(SELECT collection_id::text FROM catalog.instance_collection m
                      WHERE m.tenant_id = i.tenant_id AND m.instance_id = i.id) AS collections
          FROM catalog.instance i WHERE id = ANY(${ids}::uuid[]) AND visibility = 'public'`),
    );
  }

  /** Gợi ý khi OpenSearch hỏng: đầu nhan đề không dấu, dùng chỉ mục (tenant_id, title_key); hoặc đúng ISBN, DOI. */
  async titlePrefix(q: string, identifiers: readonly string[], limit: number): Promise<string[]> {
    const rows = await this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '1000', true)`);
      const [{ key = '' } = {}] = await tx.query<{ key: string }>(sql`SELECT catalog.title_key(${q}) AS key`);
      // title_key chỉ còn chữ, số và dấu cách, nên không có % hay _ lọt vào mẫu LIKE. Mẫu là giá trị có sẵn
      // (không phải biểu thức) để PostgreSQL dùng được chỉ mục cho phần đầu.
      return tx.query<{ id: string }>(sql`
        SELECT id FROM (
          SELECT id, 0 AS rank, length(title) AS size FROM catalog.instance
           WHERE visibility = 'public' AND id IN (SELECT instance_id FROM catalog.identifier WHERE value = ANY (${identifiers}))
          UNION ALL
          SELECT id, 1, length(title) FROM catalog.instance
           WHERE visibility = 'public' AND ${key} <> '' AND title_key LIKE ${`${key}%`}
        ) x ORDER BY rank, size, id DESC LIMIT ${limit}`);
    });
    return [...new Set(rows.map(({ id }) => id))];
  }

  /** Tên khoa theo mã, kể cả khoa đã ngừng dùng: tài liệu cũ vẫn lọc được theo khoa đó. */
  orgUnits(codes: readonly string[]) {
    return this.db.transaction((tx) =>
      tx.query<{ code: string; name: { vi: string; en?: string }; position: number }>(sql`
        SELECT code, name, position FROM iam.org_unit WHERE code = ANY (${codes}::text[])`),
    );
  }

  async publicIdsAfter(after: string | null, limit: number): Promise<string[]> {
    const rows = await this.db.transaction((tx) =>
      tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.instance
         WHERE visibility = 'public' AND id > coalesce(${after}::uuid, '00000000-0000-0000-0000-000000000000')
         ORDER BY id LIMIT ${limit}`),
    );
    return rows.map(({ id }) => id);
  }

  /**
   * Tìm đơn giản khi OpenSearch hỏng: đủ mọi từ, không dấu, trong nhan đề hoặc tác giả;
   * hoặc đúng ISBN, DOI, handle. words đã bỏ dấu và chỉ gồm chữ, số.
   */
  async simpleSearch(words: readonly string[], identifiers: readonly string[], { collection, digital }: Scope, limit: number, offset: number) {
    const patterns = words.map((word) => `%${word}%`);
    const rows = await this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '3000', true)`);
      return tx.query<{ id: string; total: string }>(sql`
        SELECT id, count(*) OVER () AS total FROM catalog.instance i
         WHERE visibility = 'public'
           AND (${collection}::uuid IS NULL OR i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id = ${collection}))
           AND (NOT ${digital}::boolean OR i.id IN (SELECT instance_id FROM access.online_object))
           AND (lower(public.unaccent(title)) LIKE ALL (${patterns})
                OR id IN (SELECT instance_id FROM catalog.identifier WHERE value = ANY (${identifiers}))
                OR id IN (SELECT instance_id FROM catalog.contribution
                           WHERE lower(public.unaccent(display_name)) LIKE ALL (${patterns})))
         ORDER BY length(title), id DESC LIMIT ${limit} OFFSET ${offset}`);
    });
    return { ids: rows.map(({ id }) => id), total: Number(rows[0]?.total ?? 0) };
  }

  async detail(id: string) {
    const [row] = await this.db.transaction((tx) =>
      tx.query(sql`
        SELECT id, kind, title, subtitle, language, publisher, published_year AS "publishedYear", abstract,
               (SELECT jsonb_build_object('code', u.code, 'name', u.name) FROM iam.org_unit u
                 WHERE (u.tenant_id, u.code) = (i.tenant_id, i.org_unit)) AS "orgUnit",
               coalesce((SELECT jsonb_agg(jsonb_build_object('name', display_name, 'role', role) ORDER BY position)
                  FROM catalog.contribution c WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id), '[]') AS contributors,
               ARRAY(SELECT a.label FROM catalog.instance_subject s
                       JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
                      WHERE s.tenant_id = i.tenant_id AND s.instance_id = i.id ORDER BY 1) AS subjects,
               coalesce((SELECT jsonb_agg(jsonb_build_object('scheme', scheme, 'value', value) ORDER BY scheme, value)
                  FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id
                   AND scheme <> 'local'), '[]') AS identifiers
          FROM catalog.instance i WHERE id = ${id} AND visibility = 'public'`),
    );
    return row ?? null;
  }

  /** Bản in còn lưu hành. Bản mất, đang sửa hay thanh lý không đưa ra cho bạn đọc. */
  copies(instanceIds: readonly string[]) {
    return this.db.transaction((tx) =>
      tx.query<{
        id: string;
        instanceId: string;
        barcode: string;
        library: Record<string, string>;
        shelf: string | null;
        callNumber: string | null;
        loanType: string;
      }>(sql`
        SELECT t.id, t.instance_id AS "instanceId", t.barcode, l.name AS library, t.shelf,
               t.call_number AS "callNumber", t.loan_type AS "loanType"
          FROM catalog.item t JOIN iam.library l ON (l.tenant_id, l.id) = (t.tenant_id, t.library_id)
         WHERE t.instance_id = ANY (${instanceIds}::uuid[]) AND t.condition = 'normal'
         ORDER BY l.code, t.shelf, t.barcode`),
    );
  }
}
