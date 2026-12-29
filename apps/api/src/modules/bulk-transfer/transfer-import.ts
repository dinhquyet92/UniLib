import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { createPackageDraft, recordByKey, removeUntouchedDrafts, resolvePlacement } from '../catalog/public/saf.js';
import type { Features } from '../events/public/features.js';
import { parseItem } from './saf.js';
import { invalid, jobs, type JobView, MAX_BROWSER_ITEMS, MAX_ITEMS, mustBeOn, wholeSchool } from './support.js';

/** Người làm: người đăng nhập (phải là biên mục toàn trường) hoặc mã người đã được lệnh `bulk-import` kiểm vai trò. */
export type Actor = Principal | { readonly actorId: string };
const who = (actor: Actor): string => ('actorId' in actor ? actor.actorId : wholeSchool(actor));

/** Tình trạng một tệp của mục, tính lại từ CSDL mỗi lần hỏi. */
export type FileState = 'waiting' | 'processing' | 'verified' | 'checksum_mismatch' | 'failed';
export interface ExpectedFile { readonly name: string; readonly label: string; readonly sha256: string }
export interface ItemView {
  readonly seq: number;
  readonly name: string;
  readonly status: 'created' | 'duplicate' | 'error' | 'undone';
  readonly instanceId: string | null;
  readonly title: string | null;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly files: readonly (ExpectedFile & { readonly state: FileState; readonly problem: string | null })[];
}
interface Detail { errors?: string[]; warnings?: string[]; files?: ExpectedFile[]; title?: string | null }

const HEX = /^[0-9a-f]{64}$/i;
const oneLine = (text: string) => text.normalize('NFC').replace(/[\s\p{C}]+/gu, ' ').trim();

/**
 * Nhập gói UniLib SAF (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6). Mỗi mục là một biểu ghi NHÁP, không công bố; tệp vào kho
 * qua đường tải sẵn có (Uploads rồi Ingestion: quét virus, kiểm PDF) với quyền đọc `closed`. Handle trong gói không được nhập
 * (cấp mới theo trường khi công bố). Dùng chung cho màn hình (≤ 200 mục) và lệnh `bulk-import` (≤ 10.000 mục).
 */
export class BulkImport {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  async begin(body: Record<string, unknown>, user: Actor): Promise<JobView> {
    const by = who(user);
    await mustBeOn(this.features);
    const name = typeof body.name === 'string' ? oneLine(body.name).slice(0, 200) : '';
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO preservation.transfer_job (kind, status, requested_by, name, options)
        VALUES ('import', 'running', ${by}, ${name || 'goi-nhap'}, ${JSON.stringify({ via: body.via === 'cli' ? 'cli' : 'browser' })}) RETURNING id`);
      await audit(tx, by, 'bulk.import.begin', `transfer:${row!.id}`, { name });
      return (await jobs(tx, 'import', row!.id))[0]!;
    });
  }

  list(user: Principal): Promise<JobView[]> {
    wholeSchool(user);
    return this.db.transaction((tx) => jobs(tx, 'import', null));
  }

  /**
   * Thêm một mục. `files`: SHA-256 mong đợi của từng tệp trong `contents`, lấy từ checksums.sha256 sau khi người gửi đã kiểm
   * thật với tệp. dryRun: chỉ kiểm, không ghi gì. Gửi lại cùng tên mục (mất mạng giữa chừng) thì trả lại mục đã có.
   */
  async addItem(jobId: string | null, body: Record<string, unknown>, user: Actor, options: { dryRun?: boolean; limit?: number } = {}): Promise<ItemView> {
    const by = who(user);
    await mustBeOn(this.features);
    const name = typeof body.name === 'string' ? body.name : '';
    if (!/^[\w.-]{1,100}$/.test(name)) throw invalid({ name: 'Tên mục chỉ gồm chữ không dấu, số, dấu chấm, gạch (tối đa 100 ký tự)' });
    const parsed = parseItem({ dublinCore: body.dublinCore, contents: body.contents, unilib: body.unilib });
    const declared = new Map<string, string>();
    for (const entry of Array.isArray(body.files) ? body.files : []) {
      const { name: file, sha256 } = (entry && typeof entry === 'object' ? entry : {}) as { name?: unknown; sha256?: unknown };
      if (typeof file === 'string' && typeof sha256 === 'string' && HEX.test(sha256)) declared.set(file, sha256.toLowerCase());
    }
    const errors = [...parsed.errors];
    const files: ExpectedFile[] = [];
    const labels = new Set<string>();
    for (const [index, line] of parsed.files.entries()) {
      const sha256 = declared.get(line.name);
      if (!sha256) errors.push(`Thiếu SHA-256 (checksums.sha256) của tệp ${line.name}`);
      let label = oneLine(line.label ?? (index === 0 ? 'Toàn văn' : line.name.replace(/\.[^.]+$/, ''))).slice(0, 100) || 'Toàn văn';
      for (let n = 2; labels.has(label.toLowerCase()); n++) label = `${label.slice(0, 94)} (${n})`;
      labels.add(label.toLowerCase());
      if (!/\.pdf$/i.test(line.name)) errors.push(`${line.name} không phải tệp PDF`);
      files.push({ name: line.name, label, sha256: sha256 ?? '' });
    }

    return this.db.transaction(async (tx) => {
      if (jobId !== null) {
        const [job] = await tx.query<{ status: string; kind: string }>(sql`
          SELECT status, kind FROM preservation.transfer_job WHERE id = ${jobId} FOR UPDATE`);
        if (!job || job.kind !== 'import') throw new NotFoundException();
        if (job.status !== 'running') throw new ConflictException({ code: 'closed', message: 'Lần nhập này đã kết thúc. Hãy bắt đầu lần nhập mới.' });
        const [same] = await tx.query<{ seq: number }>(sql`SELECT seq FROM preservation.transfer_item WHERE job_id = ${jobId} AND name = ${name}`);
        if (same && !options.dryRun) return (await this.items(tx, jobId, same.seq))[0]!;
        const [{ n } = { n: 0 }] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM preservation.transfer_item WHERE job_id = ${jobId}`);
        const limit = options.limit ?? MAX_BROWSER_ITEMS;
        if (n >= Math.min(limit, MAX_ITEMS)) throw invalid({ name: `Một lần nhập tối đa ${limit.toLocaleString('vi')} mục. Gói lớn hơn thì dùng lệnh bulk-import.` });
      } else if (!options.dryRun) {
        throw new NotFoundException();
      }

      const warnings = [...parsed.warnings];
      let instanceId: string | null = null;
      let status: ItemView['status'] = 'error';
      if (!errors.length && parsed.form) {
        const place = await resolvePlacement(tx, parsed.orgUnit, parsed.collections);
        if (place.missingCollections.length) warnings.push(`Bỏ qua bộ sưu tập không có ở trường này: ${place.missingCollections.join(', ')}`);
        if (place.missingUnit) warnings.push(`Bỏ qua khoa không có ở trường này: ${place.missingUnit}`);
        if (parsed.handle) warnings.push('Handle trong gói không được nhập: biểu ghi sẽ được cấp handle mới khi công bố');
        const known = await recordByKey(tx, parsed.key);
        if (options.dryRun) {
          instanceId = known;
          status = known ? 'duplicate' : 'created';
        } else {
          const created = await createPackageDraft(tx, parsed.form, { key: parsed.key, orgUnit: place.orgUnit, collectionIds: place.collectionIds });
          instanceId = created ?? (await recordByKey(tx, parsed.key));
          status = created ? 'created' : 'duplicate';
          if (created) await audit(tx, by, 'bulk.import.item', created, { transfer: jobId, item: name, title: parsed.form.title });
        }
      }
      const detail: Detail = { errors, warnings, files, title: parsed.form?.title ?? null };
      if (options.dryRun || jobId === null) return this.view({ seq: 0, name, status, instanceId, detail }, []);
      const [row] = await tx.query<{ seq: number }>(sql`
        INSERT INTO preservation.transfer_item (job_id, seq, name, instance_id, import_key, status, detail)
        VALUES (${jobId}, (SELECT coalesce(max(seq), 0) + 1 FROM preservation.transfer_item WHERE job_id = ${jobId}), ${name}, ${instanceId},
                ${errors.length ? null : parsed.key}, ${status}, ${JSON.stringify(detail)})
        RETURNING seq`);
      await tx.query(sql`UPDATE preservation.transfer_job SET total = total + 1 WHERE id = ${jobId}`);
      return (await this.items(tx, jobId, row!.seq))[0]!;
    });
  }

  /** Việc và từng mục, kèm tình trạng tệp tính lại từ CSDL (SHA-256 của bản gốc đã vào kho so với SHA-256 trong gói). */
  async status(jobId: string, user: Principal) {
    wholeSchool(user);
    return this.db.transaction(async (tx) => {
      const [job] = await jobs(tx, 'import', jobId);
      if (!job) throw new NotFoundException();
      return { job, items: await this.items(tx, jobId, null) };
    });
  }

  /** Chốt lần nhập. Tệp chưa vào kho hay sai SHA-256 vẫn báo ở `status`, không thành lỗi của việc này. */
  async finish(jobId: string, user: Actor) {
    const by = who(user);
    return this.db.transaction(async (tx) => {
      const [job] = await tx.query<{ status: string }>(sql`SELECT status FROM preservation.transfer_job WHERE id = ${jobId} AND kind = 'import' FOR UPDATE`);
      if (!job) throw new NotFoundException();
      const items = await this.items(tx, jobId, null);
      const count = (state: FileState) => items.flatMap(({ files }) => files).filter((file) => file.state === state).length;
      const summary = {
        created: items.filter(({ status }) => status === 'created').length, duplicate: items.filter(({ status }) => status === 'duplicate').length,
        error: items.filter(({ status }) => status === 'error').length, verified: count('verified'), mismatch: count('checksum_mismatch'),
        failed: count('failed'), pending: count('waiting') + count('processing'),
      };
      if (job.status === 'running') {
        await tx.query(sql`
          UPDATE preservation.transfer_job SET status = 'done', processed = ${items.length}, finished_at = now() WHERE id = ${jobId}`);
        await audit(tx, by, 'bulk.import.finish', `transfer:${jobId}`, summary);
      }
      return { job: (await jobs(tx, 'import', jobId))[0]!, summary, items };
    });
  }

  /** Xoá những bản nháp do lần nhập này tạo mà chưa ai sửa, chưa có bản in hay tệp số; phần còn lại giữ. */
  async undo(jobId: string, user: Actor) {
    const by = who(user);
    return this.db.transaction(async (tx) => {
      const [job] = await tx.query<{ status: string }>(sql`SELECT status FROM preservation.transfer_job WHERE id = ${jobId} AND kind = 'import' FOR UPDATE`);
      if (!job) throw new NotFoundException();
      if (job.status === 'undone') throw new ConflictException({ code: 'undone', message: 'Lần nhập này đã hoàn tác rồi.' });
      const created = await tx.query<{ instanceId: string }>(sql`
        SELECT instance_id AS "instanceId" FROM preservation.transfer_item WHERE job_id = ${jobId} AND status = 'created' AND instance_id IS NOT NULL`);
      const { removed, kept } = await removeUntouchedDrafts(tx, created.map(({ instanceId }) => instanceId));
      // Xoá biểu ghi làm khoá ngoại của mục thành null (ON DELETE SET NULL); những mục "created" mất biểu ghi chính là mục đã hoàn tác.
      if (removed.length) {
        await tx.query(sql`UPDATE preservation.transfer_item SET status = 'undone' WHERE job_id = ${jobId} AND status = 'created' AND instance_id IS NULL`);
      }
      await tx.query(sql`UPDATE preservation.transfer_job SET status = 'undone', finished_at = coalesce(finished_at, now()) WHERE id = ${jobId}`);
      await audit(tx, by, 'bulk.import.undo', `transfer:${jobId}`, { removed: removed.length, kept: kept.length });
      return { removed: removed.length, kept: kept.length };
    });
  }

  private async items(tx: Tx, jobId: string, seq: number | null): Promise<ItemView[]> {
    const rows = await tx.query<{ seq: number; name: string; status: ItemView['status']; instanceId: string | null; detail: Detail }>(sql`
      SELECT seq, name, status, instance_id AS "instanceId", detail FROM preservation.transfer_item
       WHERE job_id = ${jobId} AND (${seq}::int IS NULL OR seq = ${seq}) ORDER BY seq`);
    const ids = rows.flatMap(({ instanceId }) => instanceId ?? []);
    const stored = ids.length
      ? await tx.query<{ instanceId: string; label: string; sha256: string }>(sql`
          SELECT DISTINCT ON (o.id) o.instance_id AS "instanceId", o.label, encode(f.sha256, 'hex') AS sha256
            FROM repository.digital_object o
            JOIN repository.file f ON (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'original' AND f.scan_status = 'clean'
           WHERE o.instance_id = ANY (${ids}::uuid[]) ORDER BY o.id, f.version DESC`)
      : [];
    const uploads = ids.length
      ? await tx.query<{ instanceId: string; label: string | null; state: string; problem: string | null }>(sql`
          SELECT DISTINCT ON (instance_id, label) instance_id AS "instanceId", label, state, problem FROM repository.upload
           WHERE instance_id = ANY (${ids}::uuid[]) AND is_new ORDER BY instance_id, label, id DESC`)
      : [];
    return rows.map((row) => this.view(row, [...stored.map((s) => ({ ...s, kind: 'stored' as const })), ...uploads.map((u) => ({ ...u, kind: 'upload' as const }))]));
  }

  private view(
    row: { seq: number; name: string; status: ItemView['status']; instanceId: string | null; detail: Detail },
    facts: readonly ({ kind: 'stored'; instanceId: string; label: string; sha256: string } | { kind: 'upload'; instanceId: string; label: string | null; state: string; problem: string | null })[],
  ): ItemView {
    const { detail, instanceId } = row;
    return {
      seq: row.seq, name: row.name, status: row.status, instanceId, title: detail.title ?? null,
      errors: detail.errors ?? [], warnings: detail.warnings ?? [],
      files: (detail.files ?? []).map((file) => {
        const mine = facts.filter((fact) => fact.instanceId === instanceId && fact.label === file.label);
        const stored = mine.find((fact) => fact.kind === 'stored') as { sha256: string } | undefined;
        const upload = mine.find((fact) => fact.kind === 'upload') as { state: string; problem: string | null } | undefined;
        if (stored) return { ...file, state: stored.sha256 === file.sha256 ? 'verified' : 'checksum_mismatch', problem: null };
        if (!upload) return { ...file, state: 'waiting', problem: null };
        if (['rejected', 'infected', 'failed', 'cancelled'].includes(upload.state)) return { ...file, state: 'failed', problem: upload.problem ?? 'Tệp bị từ chối' };
        return { ...file, state: 'processing', problem: null };
      }),
    };
  }
}
