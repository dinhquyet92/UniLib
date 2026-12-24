import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { OnlineAccess } from '../access/public.js';
import type { CatalogReader } from '../catalog/public.js';
import { aliasOf, INDEX_BODY, INDEX_SCHEMA, toDocument } from './instance-index.js';
import { type OpenSearch, OpenSearchError } from './opensearch.js';

const BATCH = 500;
const RECHECK_MS = 60_000;

/** Giữ chỉ mục của trường hiện tại khớp với PostgreSQL. Chạy trong worker, theo từng trường. */
export class Indexer {
  private readonly checked = new Map<string, number>();

  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly catalog: CatalogReader,
    private readonly online: OnlineAccess,
    private readonly search: OpenSearch,
  ) {}

  /** Xử lý một lượt hàng đợi. Trả về số biểu ghi đã làm; 0 là đã hết việc. */
  @BackgroundJob({ name: 'Chỉ mục tìm kiếm', everyMs: 2_000, scope: 'tenant', drain: true })
  async drain(): Promise<number> {
    const { slug } = this.tenants.require();
    if ((this.checked.get(slug) ?? 0) < Date.now() - RECHECK_MS) {
      const current = await this.currentIndex(slug);
      if (current && current.schema > INDEX_SCHEMA) return 0; // worker bản mới hơn đang lo
      if (!current || current.schema < INDEX_SCHEMA) return this.rebuild();
      this.checked.set(slug, Date.now());
    }
    return this.locked(async (tx) => {
      const queue = await tx.query<{ id: string; token: string }>(sql`
        SELECT instance_id AS id, token FROM discovery.index_queue ORDER BY token LIMIT ${BATCH}`);
      if (queue.length === 0) return 0;
      let failed: Map<string, string>;
      try {
        failed = await this.write(aliasOf(slug), queue.map(({ id }) => id), true);
      } catch (error) {
        this.checked.delete(slug); // có thể chỉ mục vừa bị xoá: lượt sau kiểm tra lại
        throw error;
      }
      const done = queue.filter(({ id }) => !failed.has(id));
      await tx.query(sql`
        DELETE FROM discovery.index_queue q
         USING unnest(${done.map((d) => d.id)}::uuid[], ${done.map((d) => d.token)}::uuid[]) d(id, token)
         WHERE q.instance_id = d.id AND q.token = d.token`);
      if (failed.size) {
        console.error('Không lập chỉ mục được:', slug, Object.fromEntries([...failed].slice(0, 5)));
        // Xếp xuống cuối, để một biểu ghi hỏng không chặn những biểu ghi sau nó.
        await tx.query(sql`
          UPDATE discovery.index_queue SET token = uuidv7() WHERE instance_id = ANY (${[...failed.keys()]}::uuid[])`);
      }
      return done.length;
    });
  }

  /** Dựng chỉ mục mới bên cạnh rồi chuyển alias. Trong lúc đó bạn đọc vẫn tìm trên chỉ mục cũ. */
  async rebuild(): Promise<number> {
    const { slug } = this.tenants.require();
    return this.locked(async (tx) => {
      const alias = aliasOf(slug);
      const previous = await this.currentIndex(slug);
      const existing = Object.keys(
        await this.search.call<Record<string, unknown>>('GET', `/${alias}-v*/_alias?expand_wildcards=open`),
      );
      // Còn sót từ lần dựng hỏng trước. Đang giữ khoá nên không ai khác dùng.
      for (const name of existing) if (name !== previous?.name) await this.search.call('DELETE', `/${name}`);
      const version = Number(previous?.name.split('-v').at(-1) ?? 0) + 1;
      const name = `${alias}-v${version}`;
      await this.search.call('PUT', `/${name}`, INDEX_BODY);

      // Xoá trước, đọc sau: thay đổi nào đã commit tới đây đều nằm trong lượt đọc bên dưới,
      // thay đổi đến sau tạo dòng mới và được xử lý ở lượt kế tiếp.
      await tx.query(sql`DELETE FROM discovery.index_queue`);
      let count = 0;
      for (let after: string | null = null; ; ) {
        const ids = await this.catalog.publicIdsAfter(after, BATCH);
        if (ids.length === 0) break;
        const failed = await this.write(name, ids, false);
        if (failed.size) throw new Error(`Dựng chỉ mục ${name} lỗi: ${[...failed][0]?.join(' ')}`);
        count += ids.length;
        after = ids.at(-1) as string;
      }
      await this.search.call('POST', `/${name}/_refresh`);
      await this.search.call('POST', '/_aliases', {
        actions: [
          { add: { index: name, alias } },
          ...(previous ? [{ remove_index: { index: previous.name } }] : []),
        ],
      });
      this.checked.set(slug, Date.now());
      return count;
    });
  }

  /** Mỗi trường chỉ một worker ghi tại một thời điểm, để bản cũ không đè lên bản mới. */
  private locked(work: (tx: Tx) => Promise<number>): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ mine: boolean }>(sql`
        SELECT pg_try_advisory_xact_lock(hashtextextended('discovery:' || ${tx.tenantId}, 0)) AS mine`);
      return row?.mine ? work(tx) : 0;
    });
  }

  /** Mã nào không còn công bố thì xoá khỏi chỉ mục. Trả về các mã bị từ chối, kèm lý do. */
  private async write(target: string, ids: string[], requireAlias: boolean): Promise<Map<string, string>> {
    const records = new Map((await this.catalog.indexable(ids)).map((record) => [record.id, record]));
    const online = await this.online.of(ids);
    const lines = ids.flatMap((id): object[] => {
      const record = records.get(id);
      return record
        ? [{ index: { _id: id } }, toDocument(record, online.filter(({ instanceId }) => instanceId === id))]
        : [{ delete: { _id: id } }];
    });
    const reply = await this.search.call<{
      errors: boolean;
      items: Record<string, { _id: string; status: number; error?: { reason: string } }>[];
    }>('POST', `/${target}/_bulk?require_alias=${requireAlias}`, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const failed = new Map<string, string>();
    for (const item of reply.items) {
      const result = Object.values(item)[0];
      if (!result?.error) continue;
      // 400 là do chính biểu ghi. Còn lại là lỗi chung (mất alias, đĩa đầy, quá tải): dừng cả lượt.
      if (result.status !== 400) throw new Error(`OpenSearch từ chối ghi: ${result.error.reason}`);
      failed.set(result._id, result.error.reason);
    }
    return failed;
  }

  private async currentIndex(slug: string): Promise<{ name: string; schema: number } | null> {
    try {
      const found = await this.search.call<Record<string, { mappings: { _meta?: { schema?: number } } }>>(
        'GET',
        `/${aliasOf(slug)}/_mapping`,
      );
      const [name, { mappings }] = Object.entries(found)[0] as [string, { mappings: { _meta?: { schema?: number } } }];
      return { name, schema: mappings._meta?.schema ?? 0 };
    } catch (error) {
      if (error instanceof OpenSearchError && error.status === 404) return null;
      throw error;
    }
  }
}
