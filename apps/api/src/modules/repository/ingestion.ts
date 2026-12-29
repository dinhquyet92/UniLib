import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { ObjectMissingError, type ObjectStorage } from '@unilib/storage';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { Policies, PolicySettings } from '../access/public.js';
import { isRestricted } from '../access/public/restriction.js';
import { audit } from '../catalog/public.js';
import { createReadStream } from 'node:fs';
import type { FileProcessor, Output, ProcessProblem } from './file-processor.js';
import { dropOldPages, pageBlockKey, type Stale } from './page-render.js';
import { inspectPdf, type PdfReport } from './pdf-inspector.js';
import { partCount, partKey, type UploadState } from './uploads.js';
import type { VirusScanner } from './virus-scanner.js';

const PDF = 'application/pdf';
/** Worker báo còn sống mỗi BEAT; im quá LEASE thì lượt khác được làm lại việc này. */
const LEASE_SECONDS = 60;
const BEAT_MS = 15_000;
const MAX_ATTEMPTS = 7;
const TROUBLE = 'Máy quét virus, bộ xử lý tệp hoặc kho tệp đang gặp sự cố';
const PROBLEMS: Record<Exclude<ProcessProblem, 'ocr_failed'>, string> = {
  password: 'Tệp PDF đang đặt mật khẩu. Hãy bỏ mật khẩu rồi tải lại',
  broken: 'Tệp PDF hỏng, không mở được. Hãy xuất lại tệp',
  too_large: 'Tệp quá lớn để xử lý. Hãy tách nhỏ tệp',
  too_complex: 'Tệp PDF quá phức tạp, làm sạch mãi không xong. Hãy tách nhỏ hoặc xuất lại tệp',
  still_active: 'Không gỡ hết được mã JavaScript hay tệp đính kèm trong tệp. Hãy xuất lại bản PDF không có các phần này',
};
/** Lưu vào repository.file.processing; admin hiện cho thủ thư. */
interface Processing {
  readonly removed: Readonly<Record<string, number>>;
  readonly ocr: { readonly tried: number; readonly recognised: number; readonly skipped: number; readonly engine: string } | null;
  readonly ocrProblem: string | null;
}
/** Bản đọc đã qua bộ xử lý: tệp tạm, chữ từng trang và kết quả. */
interface Reading {
  readonly output: Output;
  readonly processing: Processing;
}
const TEXT_BATCH = 200;

interface Job {
  readonly id: string;
  readonly claim: string;
  readonly instanceId: string;
  readonly objectId: string;
  readonly isNew: boolean;
  readonly label: string | null;
  readonly policy: PolicySettings | null;
  readonly fileName: string;
  readonly size: number;
  readonly partSize: number;
  readonly attempts: number;
  readonly by: string | null;
}

/** Tệp không được nhận, kèm câu nói cho thủ thư. */
class RejectedFileError extends Error {
  constructor(message: string, readonly infected: { readonly found: string; readonly sha256: string } | null = null) {
    super(message);
  }
}
/** Lượt tải đã bị huỷ, hoặc worker khác đã nhận việc này. Dừng, không ghi gì nữa. */
class LostJobError extends Error {}

/**
 * Đưa tệp từ khu cách ly vào kho theo docs/05 mục 5.4: quét virus, mở thử, rồi mới chép sang nơi lưu
 * bản gốc và nơi phát, cuối cùng ghi CSDL trong một giao dịch. Hỏng ở bước nào thì bạn đọc cũng chưa
 * thấy gì. Cả lệnh ingest và màn hình thủ thư đều đi qua đây.
 */
export class Ingestion {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: ObjectStorage,
    private readonly scanner: VirusScanner,
    private readonly policies: Policies,
    /** null: chưa cài bộ xử lý cách ly; bản đọc giống hệt bản gốc. */
    private readonly processor: FileProcessor | null = null,
  ) {}

  /** Làm một việc đang chờ của trường hiện tại. false: không có việc. signal: worker sắp tắt. */
  @BackgroundJob({ name: 'Quét và cất tệp tải lên', everyMs: 1_000, scope: 'tenant', drain: true })
  async next(signal: AbortSignal, only: string | null = null): Promise<boolean> {
    const job = await this.claim(only);
    if (!job) return false;
    const lost = new AbortController();
    const beat = setInterval(() => {
      this.renew(job).then((mine) => mine || lost.abort(new LostJobError()), (error) => console.error('Không gia hạn được việc:', error.message));
    }, BEAT_MS);
    try {
      if (job.attempts > MAX_ATTEMPTS) throw new Error('worker đã dừng đột ngột nhiều lần khi xử lý tệp này');
      await this.process(job, AbortSignal.any([signal, lost.signal]));
    } catch (error) {
      await this.giveBack(job, error, signal.aborted);
    } finally {
      clearInterval(beat);
    }
    return true;
  }

  private async process(job: Job, signal: AbortSignal): Promise<void> {
    const { slug } = this.tenants.require();
    const scanned = this.read(job, signal);
    const scan = await this.scanner.scan(scanned.chunks, signal);
    if (!scan.clean) {
      if (scan.found.startsWith('Heuristics.Limits.Exceeded')) {
        throw new RejectedFileError('Tệp quá lớn hoặc quá phức tạp nên máy quét virus không kiểm hết được. Hãy tách nhỏ hoặc xuất lại tệp');
      }
      throw new RejectedFileError(
        `Tệp nhiễm mã độc (${scan.found}) nên không được nhận. Hãy quét virus máy tính đã tạo ra tệp này`,
        { found: scan.found, sha256: scanned.sha256().toString('hex') },
      );
    }
    const sha256 = scanned.sha256();
    // Mỗi lần đọc lại từ khu cách ly đều băm lại: thứ được cất phải đúng là thứ đã quét.
    const again = async <T>(use: (chunks: AsyncIterable<Buffer>) => Promise<T>): Promise<T> => {
      const { chunks, sha256: seen } = this.read(job, signal);
      const result = await use(chunks);
      if (!seen().equals(sha256)) throw new Error('Tệp ở khu cách ly bị đổi sau khi quét');
      return result;
    };
    const inspected = await again(async (chunks) => {
      const report = await inspectPdf(chunks, job.size, signal);
      if (!report.ok) throw new RejectedFileError(report.problem);
      return report;
    });
    if (!this.processor && inspected.active.length) {
      throw new RejectedFileError(`Tệp PDF có ${inspected.active.join(', ')}. Hãy xuất lại bản PDF không có các phần này`);
    }
    const reading = this.processor && (await this.prepare(this.processor, again, job.size, signal));
    try {
      const version = await this.reserve(job);
      const original = fileKey(job.objectId, version, 'original');
      // Bản gốc bị khoá chống xoá, nên lượt làm lại không được ghi thêm một bản nữa.
      if (!(job.attempts > 1 && (await this.stored('originals', original, signal))?.equals(sha256))) {
        await again((chunks) => this.storage.put(slug, 'originals', original, Readable.from(chunks), job.size, PDF));
      }
      // Bản đọc ghi đè được, nên lượt làm lại cứ ghi lại.
      const key = fileKey(job.objectId, version, 'reading');
      if (reading) await this.storage.put(slug, 'serving', key, createReadStream(reading.output.path), reading.output.size, PDF);
      else await again((chunks) => this.storage.put(slug, 'serving', key, Readable.from(chunks), job.size, PDF));
      const stale = await this.record(job, version, sha256, inspected, reading);
      await this.dropPages(stale);
    } finally {
      if (reading) await this.processor?.dispose(reading.output);
    }
    await this.clean(job.id, job).catch((error) => console.error('Chưa dọn được khu cách ly, sẽ dọn sau:', (error as Error).message));
  }

  /**
   * Làm sạch rồi OCR các trang chưa có chữ, mỗi bước trong một container cách ly. OCR hỏng vì tệp
   * (quá lâu, quá nặng) thì vẫn nhận bản đã làm sạch và ghi lại lý do; bộ xử lý hỏng thì thử lại sau.
   */
  private async prepare(
    processor: FileProcessor, again: <T>(use: (chunks: AsyncIterable<Buffer>) => Promise<T>) => Promise<T>, size: number, signal: AbortSignal,
  ): Promise<Reading> {
    const cleaned = await again((chunks) => processor.clean(chunks, size, signal));
    if (!cleaned.ok) {
      throw new RejectedFileError(cleaned.problem === 'ocr_failed' ? PROBLEMS.broken : PROBLEMS[cleaned.problem]);
    }
    if (cleaned.needOcr.length === 0) return { output: cleaned, processing: { removed: cleaned.removed, ocr: null, ocrProblem: null } };
    try {
      const recognised = await processor.ocr(cleaned, signal);
      if (!recognised.ok) return { output: cleaned, processing: { removed: cleaned.removed, ocr: null, ocrProblem: recognised.problem } };
      await processor.dispose(cleaned);
      const { tried, skipped, engine } = recognised;
      return { output: recognised, processing: { removed: cleaned.removed, ocr: { tried, recognised: recognised.recognised, skipped, engine }, ocrProblem: null } };
    } catch (error) {
      await processor.dispose(cleaned);
      throw error;
    }
  }

  private async claim(only: string | null): Promise<Job | null> {
    const claim = randomUUID();
    const [job] = await this.db.transaction((tx) =>
      tx.query<Job & Record<string, unknown>>(sql`
        UPDATE repository.upload
           SET state = 'scanning', attempts = attempts + 1, claim = ${claim}, updated_at = now(),
               next_at = now() + make_interval(secs => ${LEASE_SECONDS})
         WHERE id = (SELECT id FROM repository.upload
                      WHERE state IN ('queued','scanning','storing') AND next_at <= now() AND (${only}::uuid IS NULL OR id = ${only})
                      ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, claim, instance_id AS "instanceId", digital_object_id AS "objectId", is_new AS "isNew", label, policy,
                  file_name AS "fileName", byte_size::float8 AS size, part_size AS "partSize", attempts, created_by AS by`));
    return job ?? null;
  }

  private async renew({ id, claim }: Job): Promise<boolean> {
    const rows = await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE repository.upload SET next_at = now() + make_interval(secs => ${LEASE_SECONDS}), updated_at = now()
         WHERE id = ${id} AND claim = ${claim} AND state IN ('scanning','storing') RETURNING id`));
    return rows.length === 1;
  }

  /** Giữ một số phiên bản cho riêng lượt này. Từ đây không huỷ được nữa, vì bản gốc cất rồi thì không xoá được. */
  private reserve(job: Job): Promise<number> {
    return this.db.transaction(async (tx) => {
      // Hai người cùng tải phiên bản mới của một tài liệu thì lần lượt nhận số.
      await tx.query(sql`SELECT 1 FROM repository.digital_object WHERE id = ${job.objectId} FOR UPDATE`);
      const [row] = await tx.query<{ version: number }>(sql`
        UPDATE repository.upload u
           SET state = 'storing', updated_at = now(), version = coalesce(u.version, 1 + greatest(
                 (SELECT max(f.version) FROM repository.file f WHERE f.tenant_id = u.tenant_id AND f.digital_object_id = u.digital_object_id),
                 (SELECT max(o.version) FROM repository.upload o WHERE o.tenant_id = u.tenant_id AND o.digital_object_id = u.digital_object_id), 0))
         WHERE id = ${job.id} AND claim = ${job.claim} AND state = 'scanning' RETURNING version`);
      if (!row) throw new LostJobError();
      return row.version;
    });
  }

  private record(job: Job, version: number, sha256: Buffer, { pages, hasText }: PdfReport, reading: Reading | null): Promise<Stale[]> {
    return this.db.transaction(async (tx) => {
      await this.settle(tx, job, 'done', null);
      if (job.isNew) {
        await tx.query(sql`INSERT INTO repository.digital_object (id, instance_id, label) VALUES (${job.objectId}, ${job.instanceId}, ${job.label})`);
        // Hạn chế công bố có thể được đặt trong lúc tệp còn đang quét: tệp vẫn vào kho nhưng đóng.
        if (job.policy) await this.policies.create(job.objectId, await isRestricted(tx, job.objectId) ? { ...job.policy, level: 'closed' } : job.policy);
      }
      const output = reading?.output;
      for (const role of ['original', 'reading'] as const) {
        const own = role === 'reading' && output;
        const [file] = await tx.query<{ id: string }>(sql`
          INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, has_text, scan_status, processing)
          VALUES (${job.objectId}, ${version}, ${role}, ${fileKey(job.objectId, version, role)}, ${PDF},
                  ${own ? output.size : job.size}, ${own ? output.sha256 : sha256}, ${own ? output.pages : pages},
                  ${own ? output.text.some((page) => page.trim() !== '') : hasText}, 'clean', ${own ? reading.processing : null})
          RETURNING id`);
        if (own && file) await this.saveText(tx, job.objectId, version, file.id, output.text);
      }
      const [object] = await tx.query<{ label: string }>(sql`SELECT label FROM repository.digital_object WHERE id = ${job.objectId}`);
      await audit(tx, job.by, 'repository.file.ingested', job.instanceId, {
        objectId: job.objectId, object: object?.label, version, file: job.fileName, sha256: sha256.toString('hex'), ...(job.isNew && { policy: job.policy }),
      });
      // Bản dựng trang của phiên bản trước bị gỡ dòng CSDL (kéo theo page_image, file_key); khối trong kho xoá sau khi giao dịch xong.
      return dropOldPages(tx, job.objectId, version);
    });
  }

  /** Xoá khối ảnh trang của các bản dựng đã gỡ. Hỏng thì chỉ ghi nhật ký: khối mồ côi đã mã hoá và không còn khoá. */
  private async dropPages(stale: readonly Stale[]): Promise<void> {
    const { slug } = this.tenants.require();
    for (const { storageKey, pages } of stale) {
      for (let page = 1; page <= (pages ?? 0); page++) {
        await this.storage.delete(slug, 'serving', pageBlockKey(storageKey, page)).catch((error) => {
          console.error(`Chưa xoá được khối trang ${storageKey}/${page}:`, (error as Error).message);
        });
      }
    }
  }

  /** Chữ từng trang cho tìm toàn văn. Chỉ giữ chữ của phiên bản mới nhất; trigger báo chỉ mục trang cập nhật. */
  private async saveText(tx: Tx, objectId: string, version: number, fileId: string, text: readonly string[]): Promise<void> {
    const pages = text.map((body, i) => ({ page: i + 1, body: body.trim() })).filter(({ body }) => body !== '');
    for (let at = 0; at < pages.length; at += TEXT_BATCH) {
      const batch = pages.slice(at, at + TEXT_BATCH);
      await tx.query(sql`
        INSERT INTO repository.page_text (file_id, page, body)
        SELECT ${fileId}, page, body FROM unnest(${batch.map(({ page }) => page)}::int[], ${batch.map(({ body }) => body)}::text[]) x(page, body)`);
    }
    await tx.query(sql`
      DELETE FROM repository.page_text t USING repository.file f
       WHERE f.id = t.file_id AND f.digital_object_id = ${objectId} AND f.role = 'reading' AND f.version < ${version}`);
  }

  private async giveBack(job: Job, error: unknown, stopping: boolean): Promise<void> {
    if (error instanceof LostJobError) return;
    try {
      await this.db.transaction(async (tx) => {
        if (error instanceof RejectedFileError) {
          await this.settle(tx, job, error.infected ? 'infected' : 'rejected', error.message);
          if (error.infected) await audit(tx, job.by, 'repository.file.infected', job.instanceId, { file: job.fileName, ...error.infected });
          return;
        }
        if (error instanceof ObjectMissingError) return this.settle(tx, job, 'rejected', 'Tệp tạm không còn ở khu cách ly. Hãy tải lại');
        if (stopping) { // worker tắt theo lệnh: trả việc ngay, không tính là một lần hỏng
          await tx.query(sql`
            UPDATE repository.upload SET state = 'queued', attempts = attempts - 1, next_at = now(), updated_at = now()
             WHERE id = ${job.id} AND claim = ${job.claim}`);
          return;
        }
        console.error(`Xử lý tệp tải lên ${job.id} lỗi (lần ${job.attempts}):`, (error as Error).message);
        if (job.attempts >= MAX_ATTEMPTS) return this.settle(tx, job, 'failed', `${TROUBLE}, đã thử nhiều lần mà chưa xong`);
        await tx.query(sql`
          UPDATE repository.upload SET state = 'queued', problem = ${`${TROUBLE}. Hệ thống sẽ tự thử lại`}, updated_at = now(),
                 next_at = now() + make_interval(secs => ${5 * 2 ** job.attempts})
           WHERE id = ${job.id} AND claim = ${job.claim}`);
      });
    } catch (failure) {
      if (failure instanceof LostJobError) return;
      console.error('Không ghi được kết quả, việc sẽ được làm lại khi hết hạn giữ:', (failure as Error).message);
      return;
    }
    if (error instanceof RejectedFileError && !error.infected) await this.clean(job.id, job).catch(() => {}); // sẽ dọn sau
  }

  private async settle(tx: Tx, { id, claim }: Job, state: UploadState, problem: string | null): Promise<void> {
    const rows = await tx.query(sql`
      UPDATE repository.upload SET state = ${state}, problem = ${problem}, claim = NULL, updated_at = now()
       WHERE id = ${id} AND claim = ${claim} AND state IN ('scanning','storing') RETURNING id`);
    if (rows.length === 0) throw new LostJobError();
  }

  /**
   * Dọn cho trường hiện tại: lượt tải bỏ dở, tệp tạm của lượt đã xong, và dòng đã cũ. Tệp nhiễm và tệp hỏng
   * do sự cố được giữ 7 ngày ở khu cách ly để xem lại.
   */
  @BackgroundJob({ name: 'Dọn tệp tải lên', everyMs: 60_000, scope: 'tenant' })
  async cleanUp(): Promise<void> {
    type Old = { id: string; size: number; partSize: number; objectId: string; version: number | null; stale: boolean };
    const rows = await this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE repository.upload SET state = 'cancelled', updated_at = now()
         WHERE state = 'receiving' AND updated_at < now() - interval '1 hour'`);
      return tx.query<Old>(sql`
        SELECT * FROM (
          SELECT id, byte_size::float8 AS size, part_size AS "partSize", digital_object_id AS "objectId", version, cleaned_at,
                 state, updated_at < now() - CASE WHEN state IN ('done','cancelled') THEN interval '1 day' ELSE interval '7 days' END AS stale
            FROM repository.upload WHERE state IN ('done','cancelled','rejected','infected','failed')) u
         WHERE stale OR (cleaned_at IS NULL AND state IN ('done','cancelled','rejected')) ORDER BY id LIMIT 200`);
    });
    for (const row of rows) {
      await this.clean(row.id, row);
      if (row.version !== null) await this.dropUnrecorded(row.objectId, row.version);
      // Dọn lần nữa ngay trước khi xoá dòng: phần tệp gửi trễ sau lúc huỷ cũng không sót lại.
      if (row.stale) await this.db.transaction((tx) => tx.query(sql`DELETE FROM repository.upload WHERE id = ${row.id}`));
    }
  }

  private async clean(id: string, size: { size: number; partSize: number }): Promise<void> {
    const { slug } = this.tenants.require();
    for (let n = 1; n <= partCount(size); n++) await this.storage.delete(slug, 'quarantine', partKey(id, n));
    await this.db.transaction((tx) => tx.query(sql`UPDATE repository.upload SET cleaned_at = now() WHERE id = ${id}`));
  }

  /** Lượt hỏng giữa lúc cất: bản đọc đã chép mà CSDL không biết tới thì xoá đi. */
  private async dropUnrecorded(objectId: string, version: number): Promise<void> {
    const key = fileKey(objectId, version, 'reading');
    const [known] = await this.db.transaction((tx) => tx.query(sql`SELECT 1 FROM repository.file WHERE storage_key = ${key}`));
    if (!known) await this.storage.delete(this.tenants.require().slug, 'serving', key);
  }

  /** Đọc các phần ở khu cách ly thành một dòng, vừa đọc vừa băm. Không gom cả tệp vào bộ nhớ. */
  private read(job: Job, signal: AbortSignal): { chunks: AsyncGenerator<Buffer>; sha256: () => Buffer } {
    const { slug } = this.tenants.require();
    const { storage } = this;
    const hash = createHash('sha256');
    async function* chunks() {
      for (let n = 1; n <= partCount(job); n++) {
        for await (const chunk of (await storage.get(slug, 'quarantine', partKey(job.id, n), undefined, signal)).body) {
          signal.throwIfAborted();
          hash.update(chunk as Buffer);
          yield chunk as Buffer;
        }
      }
    }
    return { chunks: chunks(), sha256: () => hash.digest() };
  }

  private async stored(bucket: 'originals' | 'serving', key: string, signal: AbortSignal): Promise<Buffer | null> {
    try {
      const hash = createHash('sha256');
      for await (const chunk of (await this.storage.get(this.tenants.require().slug, bucket, key, undefined, signal)).body) hash.update(chunk as Buffer);
      return hash.digest();
    } catch (error) {
      if (error instanceof ObjectMissingError) return null;
      throw error;
    }
  }
}

const fileKey = (objectId: string, version: number, role: 'original' | 'reading') => `${objectId}/${version}/${role}`;
