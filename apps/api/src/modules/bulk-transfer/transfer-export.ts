import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { NotFoundException } from '@nestjs/common';
import { ObjectMissingError, type ObjectStorage } from '@unilib/storage';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { downloadableBy } from '../access/public/exportable.js';
import { audit } from '../catalog/public.js';
import { collectionTree, publicRecordIds, readPackageRecords, type PackageRecord } from '../catalog/public/saf.js';
import type { Features } from '../events/public/features.js';
import { bagInfo, BAGIT_TXT, manifestText, type Payload } from './bagit.js';
import { BulkDirError, bulkDir, prepareJobDir } from './bulk-dir.js';
import { buildContents, buildDublinCore, buildUnilibJson, checksumLines, type ContentLine, FORMAT } from './saf.js';
import { invalid, jobs, type JobView, MAX_ITEMS, mustBeOn, wholeSchool } from './support.js';
import { metadataExport, type MetadataFormat } from './metadata-export.js';

const LEASE = '2 minutes';
const MAX_ATTEMPTS = 3;
const BEAT_MS = 30_000;

interface ObjectFile {
  readonly objectId: string;
  readonly instanceId: string;
  readonly label: string;
  readonly storageKey: string;
  readonly bytes: number;
  readonly sha256: string;
}
interface Options { readonly collection: string; readonly children: boolean; readonly files: boolean }
/** Việc không làm được, kèm câu nói cho thủ thư. */
class FailedJob extends Error {}

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const slugOf = (label: string) => label.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'tep';

/**
 * Xuất gói UniLib SAF (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6). API chỉ tạo yêu cầu; việc đọc bản gốc từ kho và ghi gói vào
 * BULK_DIR là của worker (API không có khoá đọc `originals`). Mỗi tệp chỉ được đưa vào gói nếu decide.ts cho người yêu cầu
 * tải về, được băm lại lúc ghi và so với `file.sha256`; sai thì bỏ tệp, ghi nhật ký và báo trong manifest.json.
 */
export class BulkExport {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly features: Features,
    private readonly storage: ObjectStorage,
  ) {}

  async create(body: Record<string, unknown>, user: Principal): Promise<JobView> {
    const by = wholeSchool(user);
    await mustBeOn(this.features);
    const collection = typeof body.collection === 'string' ? body.collection.trim().toLowerCase() : '';
    if (!collection) throw invalid({ collection: 'Hãy chọn bộ sưu tập' });
    const options: Options = { collection, children: body.children === true, files: body.files !== false };
    return this.db.transaction(async (tx) => {
      const tree = await collectionTree(tx, collection, options.children);
      if (!tree.length) throw invalid({ collection: 'Không có bộ sưu tập này' });
      const ids = await publicRecordIds(tx, tree.map(({ id }) => id), MAX_ITEMS + 1);
      if (ids.length > MAX_ITEMS) throw invalid({ collection: `Bộ sưu tập có hơn ${MAX_ITEMS.toLocaleString('vi')} tài liệu. Hãy chọn bộ con nhỏ hơn.` });
      if (!ids.length) throw invalid({ collection: 'Bộ sưu tập chưa có tài liệu nào đã công bố' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO preservation.transfer_job (kind, requested_by, name, options, total)
        VALUES ('export', ${by}, ${`saf-${collection}`}, ${JSON.stringify(options)}, ${ids.length}) RETURNING id`);
      await audit(tx, by, 'bulk.export.request', `transfer:${row!.id}`, { ...options, records: ids.length });
      return (await jobs(tx, 'export', row!.id))[0]!;
    });
  }

  list(user: Principal): Promise<JobView[]> {
    wholeSchool(user);
    return this.db.transaction((tx) => jobs(tx, 'export', null));
  }

  async get(id: string, user: Principal) {
    wholeSchool(user);
    return this.db.transaction(async (tx) => {
      const [job] = await jobs(tx, 'export', id);
      if (!job) throw new NotFoundException();
      return job;
    });
  }

  /** Xuất chỉ metadata, tải thẳng qua API. Chỉ biểu ghi đã công bố; không có tệp nên không cần quyền đọc từng tài liệu. */
  async metadata(query: { collection?: unknown; children?: unknown; format?: unknown }, user: Principal) {
    const by = wholeSchool(user);
    await mustBeOn(this.features);
    const code = typeof query.collection === 'string' ? query.collection.trim().toLowerCase() : '';
    const format = query.format;
    if (format !== 'csv' && format !== 'json' && format !== 'xml') throw invalid({ format: 'Chọn csv, json hoặc xml' });
    return this.db.transaction(async (tx) => {
      const tree = code ? await collectionTree(tx, code, query.children === 'true' || query.children === true) : [];
      if (!tree.length) throw invalid({ collection: 'Không có bộ sưu tập này' });
      const ids = await publicRecordIds(tx, tree.map(({ id }) => id), MAX_ITEMS + 1);
      if (ids.length > MAX_ITEMS) throw invalid({ collection: `Bộ sưu tập có hơn ${MAX_ITEMS.toLocaleString('vi')} tài liệu. Hãy chọn bộ con nhỏ hơn.` });
      const records = await readPackageRecords(tx, ids);
      await audit(tx, by, 'bulk.export.metadata', `collection:${code}`, { format, records: records.length });
      return { ...metadataExport(records, format as MetadataFormat, code), name: `metadata-${code}.${format}` };
    });
  }

  /** Nhận một việc xuất đang chờ (hoặc việc worker khác bỏ dở) của trường hiện tại. false: không có việc. */
  @BackgroundJob({ name: 'Xuất hàng loạt', everyMs: 5_000, scope: 'tenant', drain: true })
  async next(signal: AbortSignal): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    const beat = setInterval(() => {
      this.db.transaction((tx) => tx.query(sql`
        UPDATE preservation.transfer_job SET lease_until = now() + ${LEASE}::interval WHERE id = ${job.id} AND status = 'running'`))
        .catch((error) => console.error('Không gia hạn được việc xuất:', error.message));
    }, BEAT_MS);
    try {
      if (job.attempts > MAX_ATTEMPTS) throw new FailedJob('Worker đã dừng đột ngột nhiều lần khi xuất gói này.');
      await this.run(job, signal);
    } catch (error) {
      await this.fail(job, error, signal.aborted);
    } finally {
      clearInterval(beat);
    }
    return true;
  }

  private claim() {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.query<{ id: string; requestedBy: string; options: Options; attempts: number }>(sql`
        UPDATE preservation.transfer_job SET status = 'running', attempts = attempts + 1, processed = 0, lease_until = now() + ${LEASE}::interval
         WHERE id = (SELECT id FROM preservation.transfer_job
                      WHERE kind = 'export' AND (status = 'queued' OR (status = 'running' AND lease_until < now()))
                      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, requested_by AS "requestedBy", options, attempts`);
      return job ?? null;
    });
  }

  private async fail(job: { id: string; requestedBy: string }, error: unknown, stopping: boolean) {
    if (stopping) return; // worker đang tắt: để hết lease cho lượt khác làm lại từ đầu
    const known = error instanceof FailedJob || error instanceof BulkDirError;
    if (!known) console.error('Xuất hàng loạt hỏng:', error);
    const message = known ? (error as Error).message : 'Xuất không xong vì lỗi máy chủ. Báo người quản trị kèm mã việc này.';
    if (this.dirOf(job.id)) await rm(this.dirOf(job.id), { recursive: true, force: true }).catch(() => undefined);
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE preservation.transfer_job SET status = 'failed', error = ${message.slice(0, 2000)}, finished_at = now(), lease_until = NULL WHERE id = ${job.id}`);
      await audit(tx, null, 'bulk.export.failed', `transfer:${job.id}`, { error: message });
    });
  }

  /** Thư mục của một lần xuất; chuỗi rỗng khi chưa đặt BULK_DIR (rm bỏ qua). */
  private dirOf(jobId: string): string {
    const root = bulkDir();
    return root ? join(root, this.tenants.require().slug, jobId) : '';
  }

  private async run(job: { id: string; requestedBy: string; options: Options }, signal: AbortSignal): Promise<void> {
    const { slug } = this.tenants.require();
    const { collection, children, files: withFiles } = job.options;
    const plan = await this.db.transaction((tx) => this.plan(tx, job, withFiles));
    const need = plan.objects.filter(({ objectId }) => plan.allowed.has(objectId)).reduce((sum, { bytes }) => sum + bytes, 0);
    await this.db.transaction((tx) => tx.query(sql`UPDATE preservation.transfer_job SET total = ${plan.records.length} WHERE id = ${job.id}`));
    if (this.dirOf(job.id)) await rm(this.dirOf(job.id), { recursive: true, force: true });
    const dest = await prepareJobDir(slug, job.id, need);
    const bag = `saf-${collection}-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;
    const root = join(dest, bag);
    const payload: Payload[] = [];
    const put = async (path: string, content: string) => {
      await writeFile(join(root, ...path.split('/')), content, { mode: 0o600 });
      payload.push({ path, sha256: sha(content), bytes: Buffer.byteLength(content) });
    };
    await mkdir(join(root, 'data', 'items'), { recursive: true, mode: 0o700 });

    const manifestItems: object[] = [];
    for (const [index, record] of plan.records.entries()) {
      signal.throwIfAborted();
      const name = String(index + 1).padStart(6, '0');
      const base = `data/items/${name}`;
      await mkdir(join(root, ...base.split('/')), { mode: 0o700 });
      const written: { name: string; sha256: string }[] = [];
      const lines: ContentLine[] = [];
      const files: object[] = [];
      const excluded: object[] = [];
      const failed: object[] = [];
      const taken = new Set<string>();
      for (const object of plan.objects.filter(({ instanceId }) => instanceId === record.id)) {
        if (!plan.allowed.has(object.objectId)) {
          if (withFiles) excluded.push({ objectId: object.objectId, label: object.label, reason: 'not_downloadable' });
          continue;
        }
        let fileName = `${slugOf(object.label)}.pdf`;
        for (let n = 2; taken.has(fileName); n++) fileName = `${slugOf(object.label)}-${n}.pdf`;
        taken.add(fileName);
        const target = join(root, ...base.split('/'), fileName);
        const outcome = await this.copyOut(slug, object, target, signal);
        if (outcome !== 'ok') {
          failed.push({ objectId: object.objectId, label: object.label, reason: outcome });
          await this.db.transaction((tx) => audit(tx, null, `bulk.export.file_${outcome}`, `file:${object.objectId}`, { transfer: job.id }));
          continue;
        }
        payload.push({ path: `${base}/${fileName}`, sha256: object.sha256, bytes: object.bytes });
        written.push({ name: fileName, sha256: object.sha256 });
        lines.push({ name: fileName, bundle: 'ORIGINAL', label: object.label });
        files.push({ name: fileName, objectId: object.objectId, label: object.label, sha256: object.sha256, bytes: object.bytes });
      }
      const dublin = buildDublinCore(record.form);
      const contents = buildContents(lines);
      const own: [string, string][] = [['dublin_core.xml', dublin], ['metadata_unilib.json', buildUnilibJson(record)], ['contents', contents]];
      if (record.handle) own.push(['handle', `${record.handle}\n`]);
      for (const [file, text] of own) {
        await put(`${base}/${file}`, text);
        written.push({ name: file, sha256: sha(text) });
      }
      await put(`${base}/checksums.sha256`, checksumLines(written));
      manifestItems.push({ name, instanceId: record.id, title: record.form.title, files, excluded, failed });
      await this.db.transaction(async (tx) => {
        await tx.query(sql`
          INSERT INTO preservation.transfer_item (job_id, seq, name, instance_id, status, detail)
          VALUES (${job.id}, ${index + 1}, ${name}, ${record.id}, 'exported',
                  ${JSON.stringify({ files: files.length, excluded: excluded.length, failed: failed.length })})`);
        await tx.query(sql`
          UPDATE preservation.transfer_job SET processed = ${index + 1}, lease_until = now() + ${LEASE}::interval WHERE id = ${job.id}`);
      });
    }
    await put('data/manifest.json', JSON.stringify({
      format: FORMAT, tenant: slug, exportedAt: new Date().toISOString(), collection, children, withFiles,
      totals: { items: plan.records.length, files: payload.filter(({ path }) => path.endsWith('.pdf')).length },
      items: manifestItems,
    }, null, 2) + '\n');
    const manifest = manifestText(payload);
    await writeFile(join(root, 'manifest-sha256.txt'), manifest, { mode: 0o600 });
    await writeFile(join(root, 'bagit.txt'), BAGIT_TXT, { mode: 0o600 });
    await writeFile(join(root, 'bag-info.txt'), bagInfo({
      'Bagging-Date': new Date().toISOString().slice(0, 10), 'Bag-Software-Agent': `UniLib ${FORMAT}`,
      'External-Description': `Bộ sưu tập ${collection}${children ? ' và bộ con' : ''}`, 'UniLib-Tenant': slug,
    }, payload), { mode: 0o600 });
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE preservation.transfer_job
           SET status = 'done', dest_path = ${root}, manifest_sha256 = ${createHash('sha256').update(manifest).digest()},
               finished_at = now(), lease_until = NULL, total = ${plan.records.length}, processed = ${plan.records.length}
         WHERE id = ${job.id}`);
      await audit(tx, null, 'bulk.export.done', `transfer:${job.id}`, { items: plan.records.length, files: payload.length, collection, children });
    });
  }

  private async plan(tx: Tx, job: { requestedBy: string; options: Options }, withFiles: boolean) {
    const { collection, children } = job.options;
    const tree = await collectionTree(tx, collection, children);
    if (!tree.length) throw new FailedJob('Bộ sưu tập này không còn nữa.');
    const ids = await publicRecordIds(tx, tree.map(({ id }) => id), MAX_ITEMS + 1);
    if (ids.length > MAX_ITEMS) throw new FailedJob(`Bộ sưu tập có hơn ${MAX_ITEMS.toLocaleString('vi')} tài liệu.`);
    const records: PackageRecord[] = await readPackageRecords(tx, ids);
    const objects = withFiles
      ? await tx.query<ObjectFile>(sql`
          SELECT o.id AS "objectId", o.instance_id AS "instanceId", o.label, f.storage_key AS "storageKey",
                 f.byte_size::float8 AS bytes, encode(f.sha256, 'hex') AS sha256
            FROM repository.digital_object o
            JOIN LATERAL (SELECT * FROM repository.file f
                           WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'original' AND f.scan_status = 'clean'
                           ORDER BY f.version DESC LIMIT 1) f ON true
           WHERE o.instance_id = ANY (${ids}::uuid[]) ORDER BY o.created_at, o.id`)
      : [];
    // Quyền đọc luôn do decide.ts quyết, hỏi lại từ CSDL lúc xuất: không dùng kết quả cũ từ lúc tạo yêu cầu.
    const allowed = withFiles ? await downloadableBy(tx, job.requestedBy, ids) : new Set<string>();
    return { records, objects, allowed };
  }

  /** Chép một bản gốc ra tệp, băm lúc ghi và so với CSDL. Sai thì xoá tệp vừa ghi. */
  private async copyOut(slug: string, object: ObjectFile, target: string, signal: AbortSignal): Promise<'ok' | 'sha256_mismatch' | 'missing'> {
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      const { body } = await this.storage.get(slug, 'originals', object.storageKey, undefined, signal);
      await pipeline(body, async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk as Buffer);
          bytes += (chunk as Buffer).length;
          yield chunk;
        }
      }, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
    } catch (error) {
      await rm(target, { force: true });
      if (error instanceof ObjectMissingError) return 'missing';
      throw error;
    }
    if (hash.digest('hex') !== object.sha256 || bytes !== object.bytes) {
      await rm(target, { force: true });
      return 'sha256_mismatch';
    }
    return 'ok';
  }
}
