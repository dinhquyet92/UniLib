import { createHash } from 'node:crypto';
import { ContentCryptoError, encryptPage, KeyRing, type ObjectStorage } from '@unilib/storage';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { FileProcessor, OutlineItem } from './file-processor.js';

/** Thông số dựng ghi vào file.processing.render (docs/dac-ta/bao-ve-noi-dung.md, mục 4.2). */
const RENDER = { width: 1240, format: 'webp', quality: 78 } as const;
/** Dòng 'page_images' đang dựng giữ chỗ bằng scan_status 'pending'; quá hạn này mà chưa xong thì coi là worker đã chết. */
const LEASE_HOURS = 2;
const WRITE_BATCH = 8;
const INSERT_BATCH = 500;
/** Tài liệu dựng hỏng thì nghỉ lâu dần (tối đa 6 giờ) trước khi thử lại; chỉ nhớ trong một tiến trình worker. */
const BACKOFF_MS = [10 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
const SCAN = 40;
const ZERO_HASH = Buffer.alloc(32);

/** Khoá của khối mã hoá một trang trong bucket serving. `storageKey` là khoá của tệp page_images. */
export const pageBlockKey = (storageKey: string, page: number): string => `${storageKey}/${page}`;

interface Candidate {
  readonly objectId: string;
  readonly version: number;
  readonly readingKey: string;
  readonly size: number;
}
export interface Stale {
  readonly storageKey: string;
  readonly pages: number | null;
}

/** Mất quyền giữ chỗ: bản dựng đã bị thay thế hay xoá (có phiên bản mới, hoặc lệnh dựng lại). */
class LostClaimError extends Error {}

/**
 * Dựng ảnh trang mã hoá cho các bản đọc (docs/dac-ta/bao-ve-noi-dung.md, mục 4.3): ảnh WebP từng trang từ bộ xử lý cách ly,
 * mỗi trang mã hoá AES-256-GCM bằng khoá riêng của tệp, khoá được bọc bằng KEK nằm ngoài CSDL. Chỉ worker và lệnh vận hành
 * chạy lớp này; API không bao giờ nạp KEK.
 *
 * Giữ chỗ: trước khi dựng, ghi một dòng file role 'page_images' ở trạng thái 'pending' (ràng buộc UNIQUE chặn hai worker cùng
 * dựng một bản). Dựng xong thì một giao dịch chuyển dòng đó sang 'clean' và ghi page_image, file_key. Chết giữa chừng thì sau
 * LEASE_HOURS dòng giữ chỗ bị gỡ và lượt sau làm lại, ghi đè khối cũ. Chỉ dòng 'clean' mới có nghĩa là đã dựng.
 */
export class PageRendering {
  private readonly failures = new Map<string, { tries: number; until: number }>();
  private warned = false;

  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: ObjectStorage,
    /** null: chưa cài bộ xử lý cách ly, không dựng được. */
    private readonly processor: FileProcessor | null,
    private readonly secretsDir: string,
  ) {}

  /** Dựng một tài liệu chưa có bản dựng của trường hiện tại. false: không có việc, hoặc chưa dựng được vì thiếu cấu hình. */
  @BackgroundJob({ name: 'Dựng ảnh trang mã hoá', everyMs: 30_000, scope: 'tenant', drain: true })
  async next(signal: AbortSignal, only: string | null = null): Promise<boolean> {
    const keys = await this.keys();
    if (!keys || !this.processor) return false;
    for (const candidate of await this.pending(only)) {
      if (this.backedOff(candidate)) continue;
      return this.attempt(candidate, keys, this.processor, signal, false);
    }
    return false;
  }

  /**
   * Lệnh vận hành: dựng lại ngay (xoá bản dựng cũ của phiên bản mới nhất rồi dựng, khoá mới). Trả về số tài liệu đã dựng.
   * Tài liệu đang có lượt khác dựng dở thì bỏ qua.
   */
  async force(only: string | null, signal: AbortSignal): Promise<{ rendered: number; failed: number }> {
    const keys = await this.keys();
    if (!keys) throw new Error(`Chưa có khoá bọc (content-kek-<phiên bản>.key) trong ${this.secretsDir}`);
    if (!this.processor) throw new Error('Chưa cấu hình bộ xử lý tệp (FILE_PROCESSOR_IMAGE)');
    let rendered = 0;
    let failed = 0;
    for (const candidate of await this.latest(only)) {
      signal.throwIfAborted();
      try {
        if (await this.attempt(candidate, keys, this.processor, signal, true, true)) rendered++;
        else failed++;
      } catch (error) {
        failed++;
        console.error(`Dựng trang tài liệu ${candidate.objectId} lỗi:`, (error as Error).message);
      }
    }
    return { rendered, failed };
  }

  /** Lệnh vận hành xoay KEK: bọc lại mọi DEK bằng KEK mới nhất, không đụng tới ảnh. Trả về số tệp đã bọc lại. */
  async rewrap(): Promise<{ rewrapped: number; failed: number }> {
    const keys = await this.keys();
    if (!keys) throw new Error(`Chưa có khoá bọc (content-kek-<phiên bản>.key) trong ${this.secretsDir}`);
    const { id: tenantId } = this.tenants.require();
    let rewrapped = 0;
    const failed = new Set<string>();
    for (;;) {
      const rows = await this.db.transaction((tx) =>
        tx.query<{ fileId: string; kekVersion: number; nonce: Buffer; wrapped: Buffer }>(sql`
          SELECT file_id AS "fileId", kek_version AS "kekVersion", nonce, wrapped FROM repository.file_key
           WHERE kek_version < ${keys.current} AND file_id <> ALL (${[...failed]}::uuid[]) ORDER BY file_id LIMIT 200`));
      if (rows.length === 0) break;
      for (const row of rows) {
        try {
          const fresh = keys.rewrap(tenantId, row.fileId, row);
          const done = await this.db.transaction((tx) =>
            tx.query(sql`
              UPDATE repository.file_key SET kek_version = ${fresh.kekVersion}, nonce = ${fresh.nonce}, wrapped = ${fresh.wrapped}
               WHERE file_id = ${row.fileId} AND kek_version = ${row.kekVersion} AND nonce = ${row.nonce} RETURNING file_id`));
          if (done.length) rewrapped++;
        } catch (error) {
          if (!(error instanceof ContentCryptoError)) throw error;
          console.error(`Không bọc lại được khoá của tệp ${row.fileId}: ${error.message}`);
          failed.add(row.fileId);
        }
      }
    }
    return { rewrapped, failed: failed.size };
  }

  /** Bản đọc mới nhất đã làm sạch mà chưa có bản dựng xong hay đang dựng. */
  private pending(only: string | null): Promise<Candidate[]> {
    return this.db.transaction((tx) => tx.query<Candidate & Record<string, unknown>>(sql`
      SELECT r.digital_object_id AS "objectId", r.version, r.storage_key AS "readingKey", r.byte_size::float8 AS size
        FROM repository.file r
       WHERE r.role = 'reading' AND r.scan_status = 'clean' AND r.media_type = 'application/pdf' AND r.processing IS NOT NULL
         AND (${only}::uuid IS NULL OR r.digital_object_id = ${only})
         AND NOT EXISTS (SELECT FROM repository.file n
                          WHERE (n.tenant_id, n.digital_object_id) = (r.tenant_id, r.digital_object_id) AND n.role = 'reading' AND n.version > r.version)
         AND NOT EXISTS (SELECT FROM repository.file p
                          WHERE (p.tenant_id, p.digital_object_id, p.version) = (r.tenant_id, r.digital_object_id, r.version) AND p.role = 'page_images'
                            AND (p.scan_status = 'clean' OR p.created_at > now() - make_interval(hours => ${LEASE_HOURS})))
       ORDER BY r.created_at, r.id LIMIT ${SCAN}`));
  }

  /** Như pending, nhưng kể cả tài liệu đã dựng. */
  private latest(only: string | null): Promise<Candidate[]> {
    return this.db.transaction((tx) => tx.query<Candidate & Record<string, unknown>>(sql`
      SELECT r.digital_object_id AS "objectId", r.version, r.storage_key AS "readingKey", r.byte_size::float8 AS size
        FROM repository.file r
       WHERE r.role = 'reading' AND r.scan_status = 'clean' AND r.media_type = 'application/pdf' AND r.processing IS NOT NULL
         AND (${only}::uuid IS NULL OR r.digital_object_id = ${only})
         AND NOT EXISTS (SELECT FROM repository.file n
                          WHERE (n.tenant_id, n.digital_object_id) = (r.tenant_id, r.digital_object_id) AND n.role = 'reading' AND n.version > r.version)
       ORDER BY r.created_at, r.id`));
  }

  /** true: đã dựng xong (hoặc người khác đang dựng); false: tệp không dựng được. Lỗi hạ tầng thì ném ra. */
  private async attempt(
    candidate: Candidate, keys: KeyRing, processor: FileProcessor, signal: AbortSignal, replace: boolean, strict = false,
  ): Promise<boolean> {
    const { id: tenantId, slug } = this.tenants.require();
    const name = `${tenantId}/${candidate.objectId}/${candidate.version}`;
    const claimed = await this.claim(candidate, replace);
    if (!claimed) return true;
    const { fileId, storageKey, replaced } = claimed;
    let pages = 0;
    try {
      const reading = await this.storage.get(slug, 'serving', candidate.readingKey, undefined, signal);
      const rendered = await processor.render(reading.body as AsyncIterable<Buffer>, candidate.size, signal);
      if (!rendered.ok) {
        await this.release(fileId);
        this.fail(name);
        console.warn(`Không dựng được trang của tài liệu ${candidate.objectId} (phiên bản ${candidate.version}): ${rendered.problem}`);
        return false;
      }
      const { dek, wrapped } = keys.newDek(tenantId, fileId);
      const hashes = createHash('sha256');
      const sizes: number[] = [];
      for (let at = 0; at < rendered.pages.length; at += WRITE_BATCH) {
        signal.throwIfAborted();
        const batch = await Promise.all(rendered.pages.slice(at, at + WRITE_BATCH).map(async ({ page, image }) => {
          const block = encryptPage(dek, fileId, page, image);
          await this.storage.put(slug, 'serving', pageBlockKey(storageKey, page), block, block.length, 'application/octet-stream');
          return block;
        }));
        pages += batch.length;
        for (const block of batch) {
          hashes.update(createHash('sha256').update(block).digest());
          sizes.push(block.length);
        }
      }
      await this.finish(fileId, { rendered, sizes, sha256: hashes.digest(), wrapped });
      if (replaced > rendered.pages.length) await this.dropBlocks(storageKey, replaced, rendered.pages.length).catch(() => {});
      this.failures.delete(name);
      return true;
    } catch (error) {
      if (error instanceof LostClaimError) {
        // Phiên bản mới đã thay thế bản này: không ai biết tới các khối vừa ghi nữa, nên dọn.
        if (!(await this.exists(candidate)) && pages > 0) await this.dropBlocks(storageKey, pages, 0).catch(() => {});
        return true;
      }
      await this.release(fileId).catch(() => {});
      this.fail(name);
      if (strict) throw error;
      console.error(`Dựng trang tài liệu ${candidate.objectId} (phiên bản ${candidate.version}) lỗi:`, (error as Error).message);
      return false;
    }
  }

  /** Giữ chỗ bằng một dòng 'pending'. null: đã có bản dựng xong hoặc lượt khác đang dựng. replaced: số trang của bản dựng cũ bị thay. */
  private claim({ objectId, version }: Candidate, replace: boolean): Promise<{ fileId: string; storageKey: string; replaced: number } | null> {
    const storageKey = `${objectId}/${version}/pages`;
    return this.db.transaction(async (tx) => {
      // Hai worker cùng giữ chỗ thì lần lượt: khoá hàng tài liệu như Ingestion.reserve.
      await tx.query(sql`SELECT 1 FROM repository.digital_object WHERE id = ${objectId} FOR UPDATE`);
      const [latest] = await tx.query<{ version: number }>(sql`
        SELECT max(version) AS version FROM repository.file WHERE digital_object_id = ${objectId} AND role = 'reading'`);
      if (latest?.version !== version) return null; // vừa có phiên bản mới hơn
      const old = await tx.query<{ pages: number | null; clean: boolean; fresh: boolean }>(sql`
        SELECT page_count AS pages, scan_status = 'clean' AS clean, created_at > now() - make_interval(hours => ${LEASE_HOURS}) AS fresh
          FROM repository.file WHERE digital_object_id = ${objectId} AND version = ${version} AND role = 'page_images'`);
      const [current] = old;
      let replaced = 0;
      if (current) {
        if (current.fresh && !current.clean) return null; // đang có worker dựng
        if (current.clean && !replace) return null;
        replaced = current.pages ?? 0;
        await tx.query(sql`DELETE FROM repository.file WHERE digital_object_id = ${objectId} AND version = ${version} AND role = 'page_images'`);
      }
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
        VALUES (${objectId}, ${version}, 'page_images', ${storageKey}, 'image/webp', 0, ${ZERO_HASH}, 'pending')
        RETURNING id`);
      return row ? { fileId: row.id, storageKey, replaced } : null;
    });
  }

  /** Một giao dịch: dòng giữ chỗ thành 'clean', thêm page_image và file_key. */
  private finish(
    fileId: string,
    { rendered, sizes, sha256, wrapped }: {
      rendered: { pages: readonly { page: number; width: number; height: number }[]; outline: readonly OutlineItem[] };
      sizes: readonly number[]; sha256: Buffer; wrapped: { kekVersion: number; nonce: Buffer; wrapped: Buffer };
    },
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      const total = sizes.reduce((sum, size) => sum + size, 0);
      const done = await tx.query(sql`
        UPDATE repository.file
           SET scan_status = 'clean', byte_size = ${total}, sha256 = ${sha256}, page_count = ${rendered.pages.length}, has_text = NULL,
               processing = ${{ render: RENDER, outline: rendered.outline }}
         WHERE id = ${fileId} AND role = 'page_images' AND scan_status = 'pending' RETURNING id`);
      if (done.length === 0) throw new LostClaimError();
      await this.savePages(tx, fileId, rendered.pages, sizes);
      await tx.query(sql`
        INSERT INTO repository.file_key (file_id, kek_version, nonce, wrapped)
        VALUES (${fileId}, ${wrapped.kekVersion}, ${wrapped.nonce}, ${wrapped.wrapped})`);
    });
  }

  private async savePages(tx: Tx, fileId: string, pages: readonly { page: number; width: number; height: number }[], sizes: readonly number[]): Promise<void> {
    for (let at = 0; at < pages.length; at += INSERT_BATCH) {
      const batch = pages.slice(at, at + INSERT_BATCH);
      await tx.query(sql`
        INSERT INTO repository.page_image (file_id, page, width, height, byte_size)
        SELECT ${fileId}, p, w, h, s FROM unnest(${batch.map(({ page }) => page)}::int[], ${batch.map(({ width }) => width)}::int[],
                                                  ${batch.map(({ height }) => height)}::int[], ${sizes.slice(at, at + INSERT_BATCH)}::int[]) x(p, w, h, s)`);
    }
  }

  /** Gỡ dòng giữ chỗ của lượt hỏng, để lượt sau (sau thời gian nghỉ) giữ chỗ lại được. */
  private release(fileId: string): Promise<void> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`DELETE FROM repository.file WHERE id = ${fileId} AND role = 'page_images' AND scan_status = 'pending'`);
    });
  }

  private async exists({ objectId, version }: Candidate): Promise<boolean> {
    const rows = await this.db.transaction((tx) => tx.query(sql`
      SELECT 1 FROM repository.file WHERE digital_object_id = ${objectId} AND version = ${version} AND role = 'page_images'`));
    return rows.length > 0;
  }

  /** Xoá các khối trang `from`..`to + 1` (đếm từ 1) của một tệp page_images. */
  private async dropBlocks(storageKey: string, from: number, to: number): Promise<void> {
    const { slug } = this.tenants.require();
    for (let page = to + 1; page <= from; page++) await this.storage.delete(slug, 'serving', pageBlockKey(storageKey, page));
  }

  /** Xoá các khối trong kho của những bản dựng đã bị gỡ khỏi CSDL (gọi sau khi giao dịch gỡ đã xong). */
  async dropStale(stale: readonly Stale[]): Promise<void> {
    for (const { storageKey, pages } of stale) {
      if (pages) await this.dropBlocks(storageKey, pages, 0).catch((error) => console.error(`Chưa xoá được khối trang ${storageKey}:`, (error as Error).message));
    }
  }

  private async keys(): Promise<KeyRing | null> {
    try {
      return await KeyRing.load(this.secretsDir);
    } catch (error) {
      if (!this.warned) {
        this.warned = true;
        console.warn(`Không dựng ảnh trang mã hoá: chưa có khoá bọc content-kek-<phiên bản>.key trong thư mục bí mật (${(error as Error).message})`);
      }
      return null;
    }
  }

  private fail(name: string): void {
    const tries = (this.failures.get(name)?.tries ?? 0) + 1;
    this.failures.set(name, { tries, until: Date.now() + BACKOFF_MS[Math.min(tries, BACKOFF_MS.length) - 1]! });
  }

  private backedOff({ objectId, version }: Candidate): boolean {
    const failure = this.failures.get(`${this.tenants.require().id}/${objectId}/${version}`);
    return !!failure && failure.until > Date.now();
  }
}

/** Gỡ các bản dựng trang của mọi phiên bản cũ hơn `version` của một tài liệu; trả về để xoá khối sau khi giao dịch xong. */
export function dropOldPages(tx: Tx, objectId: string, version: number): Promise<Stale[]> {
  return tx.query<Stale & Record<string, unknown>>(sql`
    DELETE FROM repository.file WHERE digital_object_id = ${objectId} AND role = 'page_images' AND version < ${version}
    RETURNING storage_key AS "storageKey", page_count AS pages`);
}
