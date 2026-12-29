import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { type OpenSearch, OpenSearchError } from '../discovery/public.js';
import { PAGE_INDEX_BODY, PAGE_SCHEMA, type PageRow, pageDocId, pagesAliasOf, toPageDocument } from './page-index.js';

/** Số tệp mỗi lượt, và số trang mỗi lần gửi _bulk. */
const FILES = 20;
const PAGES = 200;
const RECHECK_MS = 60_000;

/**
 * Giữ chỉ mục trang của trường hiện tại khớp với repository.page_text. Chạy trong worker, như
 * Indexer của discovery: hàng đợi do trigger ghi, mỗi trường một worker ghi tại một thời điểm.
 */
export class PageIndexer {
  private readonly checked = new Map<string, number>();

  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly search: OpenSearch,
  ) {}

  /** Một lượt hàng đợi. Trả về số tệp đã làm; 0 là hết việc. */
  @BackgroundJob({ name: 'Chỉ mục trang', everyMs: 2_000, scope: 'tenant', drain: true })
  async drain(): Promise<number> {
    const { slug } = this.tenants.require();
    if ((this.checked.get(slug) ?? 0) < Date.now() - RECHECK_MS) {
      const current = await this.currentIndex(slug);
      if (current && current.schema > PAGE_SCHEMA) return 0; // worker bản mới hơn đang lo
      if (!current || current.schema < PAGE_SCHEMA) return this.rebuild();
      this.checked.set(slug, Date.now());
    }
    return this.locked(async (tx) => {
      const queue = await tx.query<{ fileId: string; token: string }>(sql`
        SELECT file_id AS "fileId", token FROM discovery.page_queue ORDER BY token LIMIT ${FILES}`);
      if (queue.length === 0) return 0;
      const alias = pagesAliasOf(slug);
      try {
        for (const { fileId } of queue) await this.writeFile(tx, alias, fileId, true);
      } catch (error) {
        this.checked.delete(slug);
        throw error;
      }
      await tx.query(sql`
        DELETE FROM discovery.page_queue q
         USING unnest(${queue.map((q) => q.fileId)}::uuid[], ${queue.map((q) => q.token)}::uuid[]) d(file_id, token)
         WHERE q.file_id = d.file_id AND q.token = d.token`);
      return queue.length;
    });
  }

  /** Dựng chỉ mục mới bên cạnh rồi chuyển alias; trong lúc đó vẫn tìm được trên chỉ mục cũ. */
  async rebuild(): Promise<number> {
    const { slug } = this.tenants.require();
    return this.locked(async (tx) => {
      const alias = pagesAliasOf(slug);
      const previous = await this.currentIndex(slug);
      const existing = Object.keys(await this.search.call<Record<string, unknown>>('GET', `/${alias}-v*/_alias?expand_wildcards=open`));
      for (const name of existing) if (name !== previous?.name) await this.search.call('DELETE', `/${name}`);
      const version = Number(previous?.name.split('-v').at(-1) ?? 0) + 1;
      const name = `${alias}-v${version}`;
      await this.search.call('PUT', `/${name}`, PAGE_INDEX_BODY);
      // Xoá hàng đợi trước, đọc sau: thay đổi đến sau tạo dòng mới cho lượt kế tiếp.
      await tx.query(sql`DELETE FROM discovery.page_queue`);
      let count = 0;
      for (let after = '00000000-0000-0000-0000-000000000000'; ;) {
        const files = await tx.query<{ fileId: string }>(sql`
          SELECT DISTINCT file_id AS "fileId" FROM repository.page_text WHERE file_id > ${after}::uuid ORDER BY file_id LIMIT ${FILES}`);
        if (files.length === 0) break;
        for (const { fileId } of files) await this.writeFile(tx, name, fileId, false);
        count += files.length;
        after = files.at(-1)?.fileId as string;
      }
      await this.search.call('POST', `/${name}/_refresh`);
      await this.search.call('POST', '/_aliases', {
        actions: [{ add: { index: name, alias } }, ...(previous ? [{ remove_index: { index: previous.name } }] : [])],
      });
      this.checked.set(slug, Date.now());
      return count;
    });
  }

  /**
   * Ghi mọi trang của một bản đọc rồi xoá trang của các phiên bản khác cùng tài liệu số.
   * Không còn dòng nào (bản cũ, đã thay): xoá khỏi chỉ mục.
   */
  private async writeFile(tx: Tx, target: string, fileId: string, live: boolean): Promise<void> {
    let objectId: string | null = null;
    for (let after = 0; ;) {
      const rows = await tx.query<PageRow>(sql`
        SELECT o.instance_id AS "instanceId", o.id AS "objectId", t.file_id AS "fileId", t.page, t.body
          FROM repository.page_text t
          JOIN repository.file f ON (f.tenant_id, f.id) = (t.tenant_id, t.file_id)
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
         WHERE t.file_id = ${fileId} AND t.page > ${after}
           -- Tài liệu hạn chế công bố không để chữ nào trong chỉ mục; đặt hay gỡ hạn chế thì trigger xếp lại hàng đợi.
           AND NOT EXISTS (SELECT FROM repository.restriction r
                            WHERE (r.tenant_id, r.instance_id) = (o.tenant_id, o.instance_id) AND r.state = 'active')
         ORDER BY t.page LIMIT ${PAGES}`);
      if (rows.length === 0) break;
      objectId = rows[0]?.objectId ?? null;
      const lines = rows.flatMap((row) => [{ index: { _id: pageDocId(fileId, row.page) } }, toPageDocument(row)]);
      const reply = await this.search.call<{ errors: boolean; items: Record<string, { status: number; error?: { reason: string } }>[] }>(
        'POST', `/${target}/_bulk?require_alias=${live}`, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 30_000);
      const failed = reply.items.map((item) => Object.values(item)[0]).find((result) => result?.error);
      if (failed) throw new Error(`OpenSearch từ chối ghi trang: ${failed.error?.reason}`);
      after = rows.at(-1)?.page as number;
    }
    if (!live) return; // chỉ mục mới dựng chỉ có bản mới nhất
    const query = objectId
      ? { bool: { filter: [{ term: { objectId } }], must_not: [{ term: { fileId } }] } }
      : { term: { fileId } };
    await this.search.call('POST', `/${target}/_delete_by_query?conflicts=proceed&refresh=false`, { query }, 30_000);
  }

  private locked(work: (tx: Tx) => Promise<number>): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ mine: boolean }>(sql`
        SELECT pg_try_advisory_xact_lock(hashtextextended('pages:' || ${tx.tenantId}, 0)) AS mine`);
      return row?.mine ? work(tx) : 0;
    });
  }

  private async currentIndex(slug: string): Promise<{ name: string; schema: number } | null> {
    try {
      const found = await this.search.call<Record<string, { mappings: { _meta?: { schema?: number } } }>>('GET', `/${pagesAliasOf(slug)}/_mapping`);
      const [name, { mappings }] = Object.entries(found)[0] as [string, { mappings: { _meta?: { schema?: number } } }];
      return { name, schema: mappings._meta?.schema ?? 0 };
    } catch (error) {
      if (error instanceof OpenSearchError && error.status === 404) return null;
      throw error;
    }
  }
}
