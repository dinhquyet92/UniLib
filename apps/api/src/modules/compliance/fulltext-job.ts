import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ObjectMissingError, type ObjectStorage } from '@unilib/storage';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { BulkDirError, bulkDir, prepareJobDir } from '../bulk-transfer/public/dir.js';
import { audit } from '../catalog/public.js';
import { refreshItems } from './deliveries.js';
import type { FulltextFile } from './package.js';

const LEASE = '2 minutes';
const MAX_ATTEMPTS = 3;
const BEAT_MS = 30_000;
/** Việc không làm được, kèm câu nói cho người phụ trách. */
class FailedBuild extends Error {}
interface Original { readonly objectId: string; readonly instanceId: string; readonly storageKey: string; readonly bytes: number; readonly sha256: string }

/**
 * Worker chép bản gốc của những luận án đã chọn ra BULK_DIR/<trường>/<mã đợt>. Hạn chế được xét lại trước khi chép và lần nữa trước khi
 * báo xong; mỗi tệp băm lại và so với CSDL. Không gửi đi đâu cả.
 */
export class FulltextJob {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: ObjectStorage,
  ) {}

  @BackgroundJob({ name: 'Chép toàn văn gửi Thư viện Quốc gia', everyMs: 10_000, scope: 'tenant', drain: true })
  async next(signal: AbortSignal): Promise<boolean> {
    const job = await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string; attempts: number }>(sql`
        UPDATE compliance.delivery SET attempts = attempts + 1, lease_until = now() + ${LEASE}::interval
         WHERE id = (SELECT id FROM compliance.delivery WHERE state = 'building' AND (lease_until IS NULL OR lease_until < now())
                      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, attempts`);
      return row ?? null;
    });
    if (!job) return false;
    const beat = setInterval(() => {
      this.db.transaction((tx) => tx.query(sql`
        UPDATE compliance.delivery SET lease_until = now() + ${LEASE}::interval WHERE id = ${job.id} AND state = 'building'`))
        .catch((error) => console.error('Không gia hạn được việc chép toàn văn:', error.message));
    }, BEAT_MS);
    try {
      if (job.attempts > MAX_ATTEMPTS) throw new FailedBuild('Worker đã dừng đột ngột nhiều lần khi chép toàn văn của đợt này.');
      await this.run(job.id, signal);
    } catch (error) {
      if (!signal.aborted) await this.fail(job.id, error); // đang tắt: để hết lease cho lượt khác làm lại từ đầu
    } finally {
      clearInterval(beat);
    }
    return true;
  }

  private async clear(id: string): Promise<void> {
    const root = bulkDir();
    if (root) await rm(join(root, this.tenants.require().slug, id), { recursive: true, force: true });
  }

  private async fail(id: string, error: unknown): Promise<void> {
    const known = error instanceof FailedBuild || error instanceof BulkDirError;
    if (!known) console.error('Chép toàn văn gửi Thư viện Quốc gia hỏng:', error);
    const message = known ? (error as Error).message : 'Chép không xong vì lỗi máy chủ. Báo người quản trị kèm mã đợt này.';
    await this.clear(id).catch(() => undefined);
    await this.db.transaction(async (tx) => {
      await tx.query(sql`UPDATE compliance.delivery_item SET fulltext_files = NULL WHERE delivery_id = ${id} AND fulltext_files IS NOT NULL`);
      await tx.query(sql`UPDATE compliance.delivery SET state = 'failed', error = ${message.slice(0, 2000)}, lease_until = NULL, version = version + 1 WHERE id = ${id}`);
      await audit(tx, null, 'compliance.delivery.build_failed', id, { error: message });
    });
  }

  private async run(id: string, signal: AbortSignal): Promise<void> {
    const { slug } = this.tenants.require();
    const plan = await this.db.transaction(async (tx) => {
      const { items } = await refreshItems(tx, id);
      const chosen = new Set((await tx.query<{ id: string }>(sql`
        SELECT instance_id AS id FROM compliance.delivery_item WHERE delivery_id = ${id} AND fulltext_basis IS NOT NULL`)).map((row) => row.id));
      const wanted = items.filter((item) => chosen.has(item.id)).flatMap(({ sendable }) => sendable);
      const originals = await tx.query<Original>(sql`
        SELECT o.id AS "objectId", o.instance_id AS "instanceId", f.storage_key AS "storageKey", f.byte_size::float8 AS bytes, encode(f.sha256, 'hex') AS sha256
          FROM repository.digital_object o
          JOIN LATERAL (SELECT * FROM repository.file f
                         WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'original' AND f.scan_status = 'clean'
                         ORDER BY f.version DESC LIMIT 1) f ON true
         WHERE o.id = ANY (${wanted}::uuid[]) ORDER BY o.instance_id, o.created_at, o.id`);
      return { originals, missing: wanted.length - originals.length };
    });
    if (plan.missing) throw new FailedBuild(`Có ${plan.missing} tài liệu số không còn bản gốc sạch để gửi. Hãy bỏ chọn hoặc bổ sung tệp.`);
    await this.clear(id);
    const dir = plan.originals.length ? await prepareJobDir(slug, id, plan.originals.reduce((sum, { bytes }) => sum + bytes, 0)) : null;
    const files = new Map<string, FulltextFile[]>();
    for (const original of plan.originals) {
      signal.throwIfAborted();
      const own = files.get(original.instanceId) ?? [];
      // Tên theo mã, không theo nhan đề: thư mục nằm trên máy chủ, người khác liệt kê được.
      const name = `${original.instanceId}-${own.length + 1}.pdf`;
      await this.copy(slug, original, join(dir!, name), signal);
      files.set(original.instanceId, [...own, { name, sha256: original.sha256, bytes: original.bytes }]);
    }
    const changed = await this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT 1 FROM compliance.delivery WHERE id = ${id} FOR UPDATE`);
      if ((await refreshItems(tx, id)).fulltextChanged) return true;
      await tx.query(sql`
        UPDATE compliance.delivery_item i SET fulltext_files = x.files
          FROM jsonb_to_recordset(${JSON.stringify([...files].map(([instance, list]) => ({ instance, files: list })))}::jsonb) AS x(instance uuid, files jsonb)
         WHERE i.delivery_id = ${id} AND i.instance_id = x.instance`);
      await tx.query(sql`
        UPDATE compliance.delivery SET state = 'ready', dest_path = ${dir}, fulltext_built_at = now(), lease_until = NULL, error = NULL, version = version + 1 WHERE id = ${id}`);
      await audit(tx, null, 'compliance.delivery.built', id, { files: plan.originals.length });
      return false;
    });
    if (changed) throw new FailedBuild('Có tài liệu vừa bị hạn chế trong lúc chép nên đã xoá hết phần đã chép. Hãy chép lại.');
  }

  private async copy(slug: string, { storageKey, sha256, bytes }: Original, target: string, signal: AbortSignal): Promise<void> {
    const hash = createHash('sha256');
    let size = 0;
    try {
      const { body } = await this.storage.get(slug, 'originals', storageKey, undefined, signal);
      await pipeline(body, async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk as Buffer);
          size += (chunk as Buffer).length;
          yield chunk;
        }
      }, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
    } catch (error) {
      if (error instanceof ObjectMissingError) throw new FailedBuild('Kho tệp không còn bản gốc của một luận án đã chọn.');
      throw error;
    }
    if (hash.digest('hex') !== sha256 || size !== bytes) throw new FailedBuild('Bản gốc của một luận án đã chọn không khớp SHA-256. Hãy kiểm tra ở phần Bảo quản số.');
  }
}
