import { Inject, Injectable } from '@nestjs/common';
import type { Tx } from '../../../database/database.js';
export { kindFits } from '../marc/mapping.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../audit.js';
import { type StoredRecord, CatalogingService, type Visibility } from '../cataloging.service.js';
import { instanceEvent } from '../events.js';
import { normalizeIsbn } from '../identifiers.js';
import { derive, merge } from '../marc/mapping.js';
import type { InstanceKind } from '../catalog-reader.js';
import type { RecordForm } from '../record-form.js';

/** Một biểu ghi như sửa hàng loạt thấy: phần biểu mẫu, bộ sưu tập, và dấu thời gian để khoá lạc quan. */
export interface BulkRecord {
  readonly id: string;
  readonly title: string;
  readonly visibility: Visibility;
  readonly form: RecordForm;
  /** Mã bộ sưu tập, đã sắp xếp. */
  readonly collections: readonly string[];
  /** updated_at dạng chữ để giữ đủ micro giây; đưa lại nguyên văn cho write(). */
  readonly updatedAt: string;
  /** Loại mà trường MARC của biểu ghi cho thấy: đổi `kind` sang loại phù hợp với nó thì không phải sửa MARC. */
  readonly derivedKind: InstanceKind;
  /** Luận văn đang nộp hay duyệt: việc của kho số, không sửa ở đây. */
  readonly inReview: boolean;
}

export interface BulkWrite {
  /** null: không đổi phần biểu mẫu. */
  readonly form: RecordForm | null;
  /** null: không đổi bộ sưu tập. Mảng: đúng các bộ sưu tập này. */
  readonly collections: readonly string[] | null;
}
export interface BulkLog {
  /** null: việc nền không có người làm. */
  readonly actorId: string | null;
  readonly action: string;
  readonly detail: object;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Cửa của sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5) vào biên mục. Ghi bằng chính đường của
 * `CatalogingService.update`: cùng cập nhật `updated_at` và `version` (OAI-PMH báo datestamp mới), cùng sự kiện, cùng
 * lịch sử biên mục. Không sửa nhan đề, tác giả, định danh, quyền đọc: đó là việc của người gọi không đưa chúng vào `form`.
 */
@Injectable()
export class BulkEditCatalog {
  constructor(@Inject(CatalogingService) private readonly cataloging: CatalogingService) {}

  /** Mã biểu ghi theo cùng bộ lọc với danh sách biên mục. null: nhiều hơn `limit`. */
  async select(q: string, status: Visibility | null, limit: number): Promise<string[] | null> {
    const { records, more } = await this.cataloging.list({ q, status, page: 1, pageSize: limit });
    return more ? null : records.map(({ id }) => id as string);
  }

  /** Mã dán vào: mã biểu ghi, hoặc số định danh (ISBN, DOI, handle). Không khớp thì trả lại ở `unmatched`. */
  async resolve(tx: Tx, tokens: readonly string[]): Promise<{ ids: string[]; unmatched: string[] }> {
    const uuids = tokens.filter((token) => UUID.test(token)).map((token) => token.toLowerCase());
    const others = tokens.filter((token) => !UUID.test(token));
    const found = new Map<string, string[]>();
    if (uuids.length) {
      for (const { id } of await tx.query<{ id: string }>(sql`SELECT id FROM catalog.instance WHERE id = ANY (${uuids}::uuid[])`)) found.set(id, [id]);
    }
    const keys = others.flatMap((token) => [token.toLowerCase(), normalizeIsbn(token) ?? '']).filter(Boolean);
    const byValue = new Map<string, string[]>();
    if (keys.length) {
      for (const { value, id } of await tx.query<{ value: string; id: string }>(sql`
        SELECT value, instance_id AS id FROM catalog.identifier WHERE value = ANY (${keys}) ORDER BY value, instance_id`)) {
        byValue.set(value, [...(byValue.get(value) ?? []), id]);
      }
    }
    const ids = new Set<string>();
    const unmatched: string[] = [];
    for (const token of tokens) {
      const hits = UUID.test(token) ? found.get(token.toLowerCase()) : byValue.get(token.toLowerCase()) ?? byValue.get(normalizeIsbn(token) ?? '');
      if (!hits?.length) unmatched.push(token);
      else for (const id of hits) ids.add(id);
    }
    return { ids: [...ids], unmatched };
  }

  async read(tx: Tx, ids: readonly string[]): Promise<Map<string, BulkRecord>> {
    if (!ids.length) return new Map();
    const stored = new Map((await this.cataloging.loadMany(tx, ids)).map((record) => [record.id, record]));
    const rows = await tx.query<{ id: string; updatedAt: string; collections: string[]; inReview: boolean }>(sql`
      SELECT i.id, i.updated_at::text AS "updatedAt",
             ARRAY(SELECT c.collection_id FROM catalog.instance_collection c
                    WHERE (c.tenant_id, c.instance_id) = (i.tenant_id, i.id) ORDER BY 1) AS collections,
             EXISTS (SELECT FROM repository.submission s
                      WHERE (s.tenant_id, s.instance_id) = (i.tenant_id, i.id) AND s.state <> 'published') AS "inReview"
        FROM catalog.instance i WHERE i.id = ANY (${ids}::uuid[])`);
    return new Map(rows.flatMap((row) => {
      const record = stored.get(row.id);
      return record ? [[row.id, toBulk(record, row)] as const] : [];
    }));
  }

  /**
   * Ghi một biểu ghi nếu `updated_at` vẫn là `seenAt` (khoá lạc quan). Ghi xong trả `updated_at` mới.
   * 'conflict': người khác đã sửa; 'missing': biểu ghi đã bị xoá. Không ghi gì trong hai trường hợp đó.
   */
  async write(tx: Tx, id: string, seenAt: string, next: BulkWrite, log: BulkLog): Promise<{ updatedAt: string } | 'conflict' | 'missing'> {
    const [locked] = await tx.query(sql`
      SELECT 1 FROM catalog.instance WHERE id = ${id} AND updated_at = ${seenAt}::timestamptz FOR UPDATE`);
    if (!locked) {
      const [exists] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${id}`);
      return exists ? 'conflict' : 'missing';
    }
    const [record] = await this.cataloging.loadMany(tx, [id]);
    if (!record) return 'missing';
    if (next.form) {
      await this.cataloging.write(tx, record, next.form, record.marc);
    } else {
      await tx.query(sql`UPDATE catalog.instance SET version = version + 1, updated_at = now() WHERE id = ${id}`);
      await instanceEvent(tx, 'updated', id);
    }
    if (next.collections) {
      const wanted = [...next.collections];
      await tx.query(sql`DELETE FROM catalog.instance_collection WHERE instance_id = ${id} AND collection_id <> ALL (${wanted}::uuid[])`);
      if (wanted.length) {
        await tx.query(sql`
          INSERT INTO catalog.instance_collection (instance_id, collection_id) SELECT ${id}, unnest(${wanted}::uuid[])
          ON CONFLICT DO NOTHING`);
      }
    }
    await audit(tx, log.actorId, log.action, id, log.detail);
    const [row] = await tx.query<{ updatedAt: string }>(sql`SELECT updated_at::text AS "updatedAt" FROM catalog.instance WHERE id = ${id}`);
    return { updatedAt: row!.updatedAt };
  }

  /** Bộ sưu tập để chọn ở màn hình. */
  collections(tx: Tx): Promise<{ id: string; code: string; name: Record<string, string> }[]> {
    return tx.query(sql`SELECT id, code, name FROM catalog.collection ORDER BY code`);
  }

  /** Mã các bộ sưu tập có thật trong số đã cho. */
  async existingCollections(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await tx.query<{ id: string }>(sql`SELECT id FROM catalog.collection WHERE id = ANY (${[...ids]}::uuid[])`);
    return new Set(rows.map(({ id }) => id));
  }
}

function toBulk(record: StoredRecord, row: { updatedAt: string; collections: string[]; inReview: boolean }): BulkRecord {
  const marc = merge(record.marc, record.form, { id: record.id, at: record.createdAt });
  return {
    id: record.id, title: record.form.title, visibility: record.visibility, form: record.form,
    collections: row.collections, updatedAt: row.updatedAt, derivedKind: derive(marc).form.kind, inReview: row.inReview,
  };
}
