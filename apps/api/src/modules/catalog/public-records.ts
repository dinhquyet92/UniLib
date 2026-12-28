import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { InstanceKind } from './catalog-reader.js';

/** Phần mô tả của một tài liệu đang công khai, đủ để đưa ra Dublin Core. */
export interface PublicRecord {
  readonly id: string;
  readonly handle: string | null;
  readonly kind: InstanceKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly abstract: Record<string, string> | null;
  readonly authors: string[];
  readonly subjects: string[];
  /** ISBN, ISSN, DOI. */
  readonly identifiers: { readonly scheme: string; readonly value: string }[];
  /** Kiểu tệp của các bản số, kể cả bản hạn chế. */
  readonly mediaTypes: string[];
  readonly updatedAt: Date;
  /** Ngày công bố đầu tiên (YYYY-MM-DD, giờ UTC), dùng làm ngày bắt đầu embargo ở oai_openaire. */
  readonly publicSince: string;
}

export interface Scope {
  readonly collection: string | null;
  /** Chỉ tài liệu có bản số. */
  readonly digital: boolean;
}

export interface HarvestRequest extends Scope {
  /** Từ thời điểm này (gồm) tới thời điểm kia (không gồm), dạng ISO. */
  readonly from: string | null;
  readonly until: string | null;
  readonly after: { readonly at: string; readonly id: string } | null;
  readonly limit: number;
}

export interface Harvested {
  readonly id: string;
  readonly handle: string;
  /** Đủ tới micro giây, để trang sau tiếp đúng chỗ. */
  readonly at: string;
  /** false: từng công bố, nay đã gỡ. */
  readonly live: boolean;
  readonly collections: string[];
  readonly digital: boolean;
}

/** Danh mục nhìn từ bên ngoài: LMS và các bên thu thập. Bản nháp không bao giờ có mặt ở đây. */
export class PublicRecords {
  constructor(private readonly db: Database) {}

  /** Đúng thứ tự của ids; mã không còn công bố thì bỏ qua. */
  async of(ids: readonly string[]): Promise<PublicRecord[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.transaction((tx) =>
      tx.query<PublicRecord>(sql`
        SELECT id, kind, title, subtitle, language, publisher, published_year AS "publishedYear", abstract, updated_at AS "updatedAt",
               to_char(first_public_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "publicSince",
               (SELECT value FROM catalog.identifier d
                 WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id AND scheme = 'handle') AS handle,
               ARRAY(SELECT display_name FROM catalog.contribution c
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND c.role = 'author' ORDER BY position) AS authors,
               ARRAY(SELECT a.label FROM catalog.instance_subject s
                       JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
                      WHERE s.tenant_id = i.tenant_id AND s.instance_id = i.id ORDER BY 1) AS subjects,
               coalesce((SELECT jsonb_agg(jsonb_build_object('scheme', scheme, 'value', value)
                                          ORDER BY array_position(ARRAY['doi','isbn','issn'], scheme), value)
                  FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id
                   AND scheme IN ('doi','isbn','issn')), '[]') AS identifiers,
               ARRAY(SELECT DISTINCT f.media_type FROM access.online_object o
                       JOIN repository.file f ON (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.digital_object_id)
                      WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id
                        AND f.role = 'reading' AND f.scan_status = 'clean' ORDER BY 1) AS "mediaTypes"
          FROM catalog.instance i WHERE id = ANY (${ids}::uuid[]) AND visibility = 'public'`),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** Mới công bố trước. */
  newest({ collection, digital }: Scope, limit: number, offset: number): Promise<{ ids: string[]; total: number }> {
    return this.db.transaction(async (tx) => {
      const [count] = await tx.query<{ total: string }>(sql`
        SELECT count(*) AS total FROM catalog.instance i
         WHERE visibility = 'public'
           AND (${collection}::uuid IS NULL OR i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id = ${collection}))
           AND (NOT ${digital}::boolean OR i.id IN (SELECT instance_id FROM access.online_object))`);
      const rows = await tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.instance i
         WHERE visibility = 'public'
           AND (${collection}::uuid IS NULL OR i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id = ${collection}))
           AND (NOT ${digital}::boolean OR i.id IN (SELECT instance_id FROM access.online_object))
         ORDER BY first_public_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`);
      return { ids: rows.map(({ id }) => id), total: Number(count?.total ?? 0) };
    });
  }

  /** null: handle lạ, hoặc tài liệu không công khai. */
  async byHandle(handle: string): Promise<{ id: string; title: string } | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ id: string; title: string }>(sql`
        SELECT i.id, i.title FROM catalog.identifier d JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
         WHERE d.scheme = 'handle' AND d.value = ${handle} AND i.visibility = 'public'`),
    );
    return row ?? null;
  }

  /** Mọi tài liệu từng công bố và có handle, theo thứ tự sửa đổi. */
  harvest({ collection, digital, from, until, after, limit }: HarvestRequest): Promise<Harvested[]> {
    return this.db.transaction((tx) =>
      tx.query<Harvested>(sql`
        SELECT i.id, d.value AS handle, to_char(i.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
               i.visibility = 'public' AS live,
               ARRAY(SELECT collection_id::text FROM catalog.instance_collection c
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id ORDER BY 1) AS collections,
               EXISTS (SELECT FROM access.online_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id) AS digital
          FROM catalog.instance i
          JOIN catalog.identifier d ON (d.tenant_id, d.instance_id) = (i.tenant_id, i.id) AND d.scheme = 'handle'
         WHERE i.first_public_at IS NOT NULL
           AND (${from}::timestamptz IS NULL OR i.updated_at >= ${from}::timestamptz)
           AND (${until}::timestamptz IS NULL OR i.updated_at < ${until}::timestamptz)
           AND (${after?.at ?? null}::timestamptz IS NULL
                OR (i.updated_at, i.id) > (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
           AND (${collection}::uuid IS NULL OR i.id IN (SELECT instance_id FROM catalog.instance_collection WHERE collection_id = ${collection}))
           AND (NOT ${digital}::boolean OR i.id IN (SELECT instance_id FROM access.online_object))
         ORDER BY i.updated_at, i.id LIMIT ${limit}`),
    );
  }

  /** Như harvest, cho đúng một handle. */
  async harvested(handle: string): Promise<Harvested | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<Harvested>(sql`
        SELECT i.id, d.value AS handle, to_char(i.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
               i.visibility = 'public' AS live,
               ARRAY(SELECT collection_id::text FROM catalog.instance_collection c
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id ORDER BY 1) AS collections,
               EXISTS (SELECT FROM access.online_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id) AS digital
          FROM catalog.identifier d JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
         WHERE d.scheme = 'handle' AND d.value = ${handle} AND i.first_public_at IS NOT NULL`),
    );
    return row ?? null;
  }

  collections(): Promise<{ id: string; name: Record<string, string> }[]> {
    return this.db.transaction((tx) => tx.query(sql`SELECT id, name FROM catalog.collection ORDER BY code`));
  }

  /** Lần sửa sớm nhất trong những gì harvest trả về; null khi chưa có gì. */
  async earliest(): Promise<Date | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ at: Date }>(sql`
        SELECT updated_at AS at FROM catalog.instance WHERE first_public_at IS NOT NULL ORDER BY updated_at, id LIMIT 1`),
    );
    return row?.at ?? null;
  }
}
