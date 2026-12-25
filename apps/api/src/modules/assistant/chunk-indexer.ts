import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { type OpenSearch, OpenSearchError } from '../discovery/public.js';
import type { Budget } from './budget.js';
import { CHUNK_SCHEMA, chunkIndexBody, chunksAliasOf } from './chunk-index.js';
import { split } from './chunks.js';
import { BudgetExceeded } from './public/errors.js';
import type { AssistantProvider } from './public/provider.js';
import { modelVersion, type Readiness } from './readiness.js';
import { vectorOf } from './retriever.js';

/** Số đoạn mỗi lần tính vector, và mỗi lần gửi _bulk. */
const BATCH = 64;
/** Giữ việc chừng này phút; mỗi lô xong thì giữ thêm. */
const LEASE_MINUTES = 5;
const EMBED_TIMEOUT_MS = 60_000;

interface Claimed extends Record<string, unknown> {
  readonly objectId: string;
  readonly fileId: string;
  readonly claim: string;
}
interface Piece {
  readonly page: number;
  readonly start: number;
  readonly length: number;
  readonly text: string;
}

/**
 * Giữ chỉ mục đoạn văn của trường khớp với assistant.eligible_object (docs/dac-ta/assistant.md, mục 4). So định kỳ thay vì dùng
 * trigger, vì tài liệu còn hết điều kiện theo ngày: giấy phép hết hạn, lớp kết thúc. Tài liệu hết điều kiện mà chưa kịp dọn cũng
 * không lộ: Retriever kiểm lại ở mỗi câu hỏi.
 */
export class ChunkIndexer {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly ready: Readiness,
    private readonly budget: Budget,
  ) {}

  /** Một lượt: dọn, ghi phần còn thiếu vào OpenSearch, rồi tính vector cho một tài liệu. Trả về true nếu còn việc. */
  @BackgroundJob({ name: 'Chỉ mục trợ lý AI', everyMs: 60_000, scope: 'tenant', drain: true })
  async sync(signal: AbortSignal): Promise<boolean> {
    const { provider, search } = this.ready;
    if (!search) return false;
    await this.prune(search, provider); // chạy cả khi trường đã tắt trợ lý
    if (!provider || !(await this.ready.enabled())) return false;
    await this.publish(search, provider);
    const next = await this.claim(modelVersion(provider));
    if (!next) return false;
    await this.embed(provider, next, signal);
    await this.publish(search, provider);
    return !signal.aborted;
  }

  /** Xoá tài liệu hết điều kiện, đã có bản đọc mới, hoặc tính bằng mô hình cũ. */
  private async prune(search: OpenSearch, provider: AssistantProvider | null): Promise<void> {
    await this.locked(async (tx) => {
      const model = provider && modelVersion(provider);
      await tx.query(sql`
        DELETE FROM assistant.document d
         WHERE (${model}::text IS NOT NULL AND d.model <> ${model}::text)
            OR NOT EXISTS (SELECT FROM assistant.eligible_object e
                            WHERE (e.tenant_id, e.digital_object_id, e.file_id) = (d.tenant_id, d.digital_object_id, d.file_id))`);
      const rows = await tx.query<{ fileId: string }>(sql`SELECT file_id AS "fileId" FROM assistant.document WHERE indexed_at IS NOT NULL`);
      // Theo danh sách còn giữ, không theo danh sách vừa xoá: lượt trước hỏng giữa chừng, hay dòng mất theo khoá ngoại, cũng được dọn.
      try {
        await search.call('POST', `/${this.alias()}/_delete_by_query?conflicts=proceed&refresh=true`, {
          query: { bool: { must_not: { terms: { fileId: rows.map(({ fileId }) => fileId) } } } },
        }, 30_000);
      } catch (error) {
        if (!(error instanceof OpenSearchError && error.status === 404)) throw error; // chưa có chỉ mục
      }
    });
  }

  /** Nhận một tài liệu chưa có đủ vector. Hai worker không nhận cùng một tài liệu. */
  private claim(model: string): Promise<Claimed | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Claimed>(sql`
        INSERT INTO assistant.document AS d (digital_object_id, file_id, model, claim, next_at)
        SELECT e.digital_object_id, e.file_id, ${model}, gen_random_uuid(), now() + make_interval(mins => ${LEASE_MINUTES})
          FROM assistant.eligible_object e LEFT JOIN assistant.document o ON (o.tenant_id, o.digital_object_id) = (e.tenant_id, e.digital_object_id)
         WHERE o.digital_object_id IS NULL OR (o.embedded_at IS NULL AND o.next_at <= now())
         ORDER BY o.next_at NULLS FIRST, e.digital_object_id LIMIT 1
        ON CONFLICT (tenant_id, digital_object_id) DO UPDATE SET claim = EXCLUDED.claim, next_at = EXCLUDED.next_at
         WHERE d.embedded_at IS NULL AND d.next_at <= now()
        RETURNING digital_object_id AS "objectId", file_id AS "fileId", claim`);
      return row ?? null;
    });
  }

  /** Cắt đoạn rồi tính vector theo lô, lô nào xong lưu lô đó: làm lại thì chỉ tính phần còn thiếu. */
  private async embed(provider: AssistantProvider, job: Claimed, signal: AbortSignal): Promise<void> {
    try {
      const missing = await this.missing(job);
      for (let at = 0; at < missing.length; at += BATCH) {
        if (signal.aborted) return;
        const batch = missing.slice(at, at + BATCH);
        // Tài liệu có thể vừa bị gỡ hay tắt allow_ai: hỏi lại trước mỗi lần gửi nội dung đi.
        if (!(await this.stillAllowed(job))) return;
        const texts = batch.map(({ text }) => text);
        const { value: vectors } = await this.budget.run('index', provider.embedCeiling(texts), async () => {
          const reply = await provider.embed(texts, 'document', AbortSignal.any([signal, AbortSignal.timeout(EMBED_TIMEOUT_MS)]));
          return { value: texts.map((_, n) => vectorOf(reply.vectors[n], provider)), cost: reply.cost };
        });
        if (!(await this.store(job, batch, vectors))) return;
      }
      await this.db.transaction((tx) => tx.query(sql`
        UPDATE assistant.document SET embedded_at = now(), problem = NULL WHERE digital_object_id = ${job.objectId} AND claim = ${job.claim}`));
    } catch (error) {
      if (signal.aborted) return; // worker đang tắt: hết hạn giữ việc thì lượt sau làm tiếp
      await this.postpone(job, error as Error);
    }
  }

  private missing({ fileId }: Claimed): Promise<Piece[]> {
    return this.db.transaction(async (tx) => {
      const pages = await tx.query<{ page: number; body: string }>(sql`SELECT page, body FROM repository.page_text WHERE file_id = ${fileId} ORDER BY page`);
      const done = new Set((await tx.query<{ page: number; start: number }>(sql`
        SELECT page, start_at AS start FROM assistant.chunk WHERE file_id = ${fileId}`)).map(({ page, start }) => `${page}:${start}`));
      return pages.flatMap(({ page, body }) => split(body)
        .filter(({ start }) => !done.has(`${page}:${start}`))
        .map(({ start, length }) => ({ page, start, length, text: body.slice(start, start + length) })));
    });
  }

  private stillAllowed({ objectId, fileId, claim }: Claimed): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query(sql`
        UPDATE assistant.document d SET next_at = now() + make_interval(mins => ${LEASE_MINUTES})
          FROM assistant.eligible_object e
         WHERE d.digital_object_id = ${objectId} AND d.claim = ${claim}
           AND (e.tenant_id, e.digital_object_id, e.file_id) = (d.tenant_id, d.digital_object_id, ${fileId}::uuid)
        RETURNING 1 AS ok`);
      return rows.length > 0;
    });
  }

  private store({ objectId, fileId, claim }: Claimed, pieces: readonly Piece[], vectors: readonly (readonly number[])[]): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [mine] = await tx.query(sql`SELECT 1 AS ok FROM assistant.document WHERE digital_object_id = ${objectId} AND claim = ${claim} FOR UPDATE`);
      if (!mine) return false;
      await tx.query(sql`
        INSERT INTO assistant.chunk (digital_object_id, file_id, page, start_at, length, embedding)
        SELECT ${objectId}, ${fileId}, x.page, x.start_at, x.length, x.embedding::real[]
          FROM unnest(${pieces.map((p) => p.page)}::int[], ${pieces.map((p) => p.start)}::int[], ${pieces.map((p) => p.length)}::int[],
                      ${vectors.map((v) => `{${v.join(',')}}`)}::text[]) x(page, start_at, length, embedding)
        ON CONFLICT (tenant_id, file_id, page, start_at) DO NOTHING`);
      return true;
    });
  }

  /** Hết hạn mức thì chờ sang ngày; lỗi khác thì thử lại thưa dần. Chỉ ghi loại lỗi, không ghi nội dung tài liệu. */
  private async postpone({ objectId, claim }: Claimed, error: Error): Promise<void> {
    const waiting = error instanceof BudgetExceeded;
    if (!waiting) console.error(`Trợ lý AI: chưa lập được chỉ mục cho tài liệu ${objectId}: ${error.name}`);
    const problem = waiting ? 'Hết hạn mức lập chỉ mục trong ngày' : `Lỗi khi tính vector (${error.name})`;
    await this.db.transaction((tx) => tx.query(sql`
      UPDATE assistant.document
         SET problem = ${problem}, attempts = attempts + ${waiting ? 0 : 1}, claim = NULL,
             next_at = CASE WHEN ${waiting} THEN (access.today() + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
                            ELSE now() + make_interval(mins => least(360, 2 ^ least(attempts, 9))::int) END
       WHERE digital_object_id = ${objectId} AND claim = ${claim}`));
  }

  /** Ghi vào OpenSearch những tài liệu đã đủ vector. Chỉ mục chưa có hay sai cấu trúc thì dựng cái mới bên cạnh rồi chuyển alias. */
  private async publish(search: OpenSearch, provider: AssistantProvider): Promise<void> {
    const model = modelVersion(provider);
    await this.locked(async (tx) => {
      const alias = this.alias();
      const current = await currentIndex(search, alias);
      const fits = current?.schema === CHUNK_SCHEMA && current.model === model;
      if (current && current.schema > CHUNK_SCHEMA) return; // worker bản mới hơn đang lo
      const waiting = await tx.query<{ objectId: string }>(sql`
        SELECT digital_object_id AS "objectId" FROM assistant.document
         WHERE embedded_at IS NOT NULL AND model = ${model} AND (${!fits} OR indexed_at IS NULL) ORDER BY digital_object_id`);
      if (fits && waiting.length === 0) return;

      let target = alias;
      if (!fits) {
        const existing = Object.keys(await search.call<Record<string, unknown>>('GET', `/${alias}-v*/_alias?expand_wildcards=open`));
        for (const name of existing) if (name !== current?.name) await search.call('DELETE', `/${name}`); // bỏ dở từ lần trước
        target = `${alias}-v${Number(current?.name.split('-v').at(-1) ?? 0) + 1}`;
        await search.call('PUT', `/${target}`, chunkIndexBody(model, provider.embedding.dimensions));
      }
      for (const { objectId } of waiting) await this.write(tx, search, target, objectId);
      await search.call('POST', `/${target}/_refresh`);
      if (!fits) {
        await search.call('POST', '/_aliases', {
          actions: [{ add: { index: target, alias } }, ...(current ? [{ remove_index: { index: current.name } }] : [])],
        });
      }
      await tx.query(sql`UPDATE assistant.document SET indexed_at = now() WHERE digital_object_id = ANY (${waiting.map(({ objectId }) => objectId)}::uuid[])`);
    });
  }

  private async write(tx: Tx, search: OpenSearch, target: string, objectId: string): Promise<void> {
    for (let after = '00000000-0000-0000-0000-000000000000'; ; ) {
      const rows = await tx.query<{ id: string; fileId: string; start: number; length: number; embedding: number[]; body: string }>(sql`
        SELECT c.id, c.file_id AS "fileId", c.start_at AS start, c.length, c.embedding, t.body
          FROM assistant.chunk c JOIN repository.page_text t ON (t.tenant_id, t.file_id, t.page) = (c.tenant_id, c.file_id, c.page)
         WHERE c.digital_object_id = ${objectId} AND c.id > ${after}::uuid ORDER BY c.id LIMIT ${BATCH}`);
      if (rows.length === 0) return;
      const lines = rows.flatMap(({ id, fileId, start, length, embedding, body }) => [
        { index: { _id: id } }, { objectId, fileId, body: body.slice(start, start + length).normalize('NFC'), embedding },
      ]);
      const reply = await search.call<{ items: Record<string, { error?: { reason: string } }>[] }>(
        'POST', `/${target}/_bulk`, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 30_000);
      const failed = reply.items.map((item) => Object.values(item)[0]).find((result) => result?.error);
      if (failed) throw new Error(`OpenSearch từ chối ghi đoạn văn: ${failed.error?.reason}`);
      after = rows.at(-1)!.id;
    }
  }

  private alias(): string {
    return chunksAliasOf(this.tenants.require().slug);
  }

  /** Mỗi trường một worker ghi chỉ mục tại một thời điểm; worker khác bỏ lượt. */
  private locked(work: (tx: Tx) => Promise<void>): Promise<void> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ mine: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtextextended('chunks:' || ${tx.tenantId}, 0)) AS mine`);
      if (row?.mine) await work(tx);
    });
  }
}

async function currentIndex(search: OpenSearch, alias: string): Promise<{ name: string; schema: number; model: string } | null> {
  try {
    const found = await search.call<Record<string, { mappings: { _meta?: { schema?: number; model?: string } } }>>('GET', `/${alias}/_mapping`);
    const [name, { mappings }] = Object.entries(found)[0]!;
    return { name, schema: mappings._meta?.schema ?? 0, model: mappings._meta?.model ?? '' };
  } catch (error) {
    if (error instanceof OpenSearchError && error.status === 404) return null;
    throw error;
  }
}
