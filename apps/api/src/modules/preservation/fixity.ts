import { createHash } from 'node:crypto';
import type { PreservationEvents } from '@unilib/contracts/events/preservation';
import { type ObjectStorage, ObjectMissingError } from '@unilib/storage';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { audit } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';
import type { Features } from '../events/public/features.js';
import type { Notifier } from '../notification/public/notify.js';
import { inWindow, loadSettings, type Settings, vietnamHour } from './settings.js';
import { FAILED, STORAGE } from './templates.js';
import { Throttle } from './throttle.js';

export const FEATURE = 'preservation';
const emit = emitter<PreservationEvents>();

/** Tối đa chừng này tệp mỗi lượt chạy, rồi đọc lại cài đặt và cờ (đổi trần MB/s hay cửa sổ có hiệu lực trong vài phút). */
const RUN_LIMIT = 50;
/** Đọc kho lỗi chừng này lần liền thì coi là kho không đọc được, không phải tệp hỏng. */
export const STORAGE_ERRORS = 5;
/** Kho không đọc được thì thử lại thưa. */
const STORAGE_BACKOFF_MS = 15 * 60_000;
const STATES_FAILING = ['mismatch', 'missing'];

type Role = 'original' | 'reading';
interface Claimed {
  readonly id: string;
  readonly objectId: string;
  readonly role: Role;
  readonly storageKey: string;
  readonly size: number;
  readonly sha256: Buffer;
  readonly state: string;
}
type Outcome =
  | { readonly kind: 'ok'; readonly bucket: Bucket; readonly bytes: number; readonly ms: number; readonly actual: Buffer }
  | { readonly kind: 'mismatch'; readonly bucket: Bucket; readonly bytes: number; readonly ms: number; readonly actual: Buffer }
  | { readonly kind: 'missing'; readonly bucket: Bucket; readonly bytes: number; readonly ms: number }
  | { readonly kind: 'error'; readonly bucket: Bucket; readonly bytes: number; readonly ms: number; readonly detail: string };
type Bucket = 'originals' | 'serving';
const bucketOf = (role: Role): Bucket => (role === 'original' ? 'originals' : 'serving');

/** Chỉ tên và mã lỗi, không có thông điệp: thông điệp của S3 có thể chứa tên bucket và khoá. */
function describe(error: unknown): string {
  const e = error as { name?: string; Code?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  return [e.name ?? 'Error', e.Code ?? e.code, e.$metadata?.httpStatusCode].filter((x) => x !== undefined).join(' ').slice(0, 200);
}

/**
 * Kiểm toàn vẹn tệp original (bucket originals) và reading (bucket serving): đọc luồng, băm SHA-256, so với repository.file
 * (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1). Phát hiện chứ không tự sửa. Chỉ worker chạy: API không có khoá đọc hai bucket này.
 *
 * Tệp được nhận bằng lease (SKIP LOCKED), nên hai worker không kiểm trùng; worker chết giữa chừng thì hết lease là lượt khác làm lại.
 * Không giữ giao dịch trong lúc đọc kho.
 */
export class Fixity {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: ObjectStorage,
    private readonly features: Features,
    private readonly notifier: Notifier,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Trả về số tệp đã kiểm; còn việc thì chạy tiếp ngay (drain). Ngoài cửa sổ giờ chỉ kiểm tệp cần kiểm lại gấp. */
  @BackgroundJob({ name: 'Kiểm toàn vẹn tệp', everyMs: 60_000, scope: 'tenant', drain: true })
  async run(signal: AbortSignal): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    const settings = await this.db.transaction(loadSettings);
    if (settings.consecutiveErrors >= STORAGE_ERRORS && settings.lastRunAt && this.clock() - new Date(settings.lastRunAt).getTime() < STORAGE_BACKOFF_MS) return 0;
    let done = 0;
    let errors = 0;
    while (done < RUN_LIMIT && !signal.aborted && errors < STORAGE_ERRORS) {
      const file = await this.claim(settings, inWindow(vietnamHour(this.clock()), settings));
      if (!file) break;
      let outcome: Outcome;
      try {
        outcome = await this.verify(file, settings, signal);
      } catch (error) {
        await this.release(file.id); // bị huỷ giữa chừng: không để lease giữ tệp
        if (signal.aborted) break;
        throw error;
      }
      errors = await this.record(file, outcome);
      done++;
    }
    if (done) {
      await this.db.transaction((tx) => tx.query(sql`
        INSERT INTO preservation.setting (last_run_at, last_run_files) VALUES (now(), ${done})
        ON CONFLICT (tenant_id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, last_run_files = EXCLUDED.last_run_files`));
    }
    return done;
  }

  /** Nhận một tệp để kiểm. Tệp cần kiểm lại gấp đi trước và không bị cửa sổ giờ chặn. */
  private claim(settings: Settings, open: boolean): Promise<Claimed | null> {
    const bps = settings.maxMbps * 1_000_000;
    return this.db.transaction(async (tx) => {
      const [urgent] = await tx.query<Claimed & Record<string, unknown>>(sql`
        UPDATE repository.file f SET fixity_lease_until = now() + interval '15 minutes' + make_interval(secs => f.byte_size::float8 / ${bps} * 2)
         WHERE f.id = (SELECT id FROM repository.file
                        WHERE role IN ('original','reading') AND scan_status = 'clean' AND fixity_checked_at IS NULL AND fixity_state <> 'unchecked'
                          AND (fixity_lease_until IS NULL OR fixity_lease_until < now())
                        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING f.id AS id, f.digital_object_id AS "objectId", f.role, f.storage_key AS "storageKey", f.byte_size::float8 AS size, f.sha256, f.fixity_state AS state`);
      if (urgent || !open) return urgent ?? null;
      // Bản gốc trước, bản đọc sau. Mỗi vai trò một lần hỏi để chỉ mục (tenant_id, fixity_checked_at NULLS FIRST) trả đúng thứ tự mà không phải sắp xếp lại.
      for (const role of ['original', 'reading']) {
        const [due] = await tx.query<Claimed & Record<string, unknown>>(sql`
          UPDATE repository.file f SET fixity_lease_until = now() + interval '15 minutes' + make_interval(secs => f.byte_size::float8 / ${bps} * 2)
           WHERE f.id = (SELECT id FROM repository.file
                          WHERE role = ${role} AND scan_status = 'clean' AND fixity_state <> 'lost'
                            AND (fixity_lease_until IS NULL OR fixity_lease_until < now())
                            AND (fixity_checked_at IS NULL OR fixity_checked_at < now() - make_interval(days => ${settings.intervalDays}))
                          ORDER BY fixity_checked_at NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING f.id AS id, f.digital_object_id AS "objectId", f.role, f.storage_key AS "storageKey", f.byte_size::float8 AS size, f.sha256, f.fixity_state AS state`);
        if (due) return due;
      }
      return null;
    });
  }

  private release(id: string): Promise<unknown> {
    return this.db.transaction((tx) => tx.query(sql`UPDATE repository.file SET fixity_lease_until = NULL WHERE id = ${id}`)).catch(() => {});
  }

  /** Đọc luồng, băm, không nạp cả tệp vào bộ nhớ. Lỗi mạng, hết giờ, AccessDenied là `error`, không phải tệp hỏng. */
  private async verify(file: Claimed, settings: Settings, signal: AbortSignal): Promise<Outcome> {
    const bucket = bucketOf(file.role);
    const started = performance.now();
    const took = () => Math.round(performance.now() - started);
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      const { body } = await this.storage.get(this.tenants.require().slug, bucket, file.storageKey, undefined, signal);
      try {
        const throttle = new Throttle(settings.maxMbps * 1_000_000, signal);
        for await (const chunk of body) {
          hash.update(chunk as Buffer);
          bytes += (chunk as Buffer).length;
          await throttle.took((chunk as Buffer).length);
        }
      } finally {
        body.destroy();
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ObjectMissingError) return { kind: 'missing', bucket, bytes: 0, ms: took() };
      return { kind: 'error', bucket, bytes, ms: took(), detail: describe(error) };
    }
    const actual = hash.digest();
    return { kind: actual.equals(file.sha256) && bytes === file.size ? 'ok' : 'mismatch', bucket, bytes, ms: took(), actual };
  }

  /** Ghi kết quả. Trả về số lần đọc kho lỗi liên tiếp sau lần này. */
  private record(file: Claimed, outcome: Outcome): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx.query<{ state: string }>(sql`
        SELECT fixity_state AS state FROM repository.file WHERE id = ${file.id} FOR UPDATE`);
      // Tệp vừa bị gỡ hợp lệ giữa lúc kiểm: không báo gì.
      if (!current) return 0;
      if (outcome.kind === 'error') return this.recordError(tx, file, outcome);
      // Đọc được kho thì hết cảnh báo "kho không đọc được".
      await tx.query(sql`
        UPDATE preservation.setting SET consecutive_errors = 0, storage_alert_at = NULL
         WHERE consecutive_errors > 0 OR storage_alert_at IS NOT NULL`);
      const failing = STATES_FAILING.includes(current.state) || current.state === 'lost';
      const suspected = await this.suspected(tx, file.id);
      if (outcome.kind === 'ok') await this.recordOk(tx, file, outcome, failing, suspected);
      else await this.recordFailure(tx, file, outcome, current.state, failing || suspected);
      return 0;
    });
  }

  /** Lần kiểm gần nhất (không tính lỗi đọc) là một lần nghi hỏng chưa được xác nhận. */
  private async suspected(tx: Tx, fileId: string): Promise<boolean> {
    const [last] = await tx.query<{ outcome: string; attempt: number }>(sql`
      SELECT outcome, attempt FROM preservation.fixity_check
       WHERE file_id = ${fileId} AND outcome <> 'error' ORDER BY checked_at DESC, id DESC LIMIT 1`);
    return last !== undefined && last.attempt === 1 && STATES_FAILING.includes(last.outcome);
  }

  private async recordOk(tx: Tx, file: Claimed, outcome: Outcome & { kind: 'ok' }, wasFailing: boolean, suspected: boolean): Promise<void> {
    await tx.query(sql`
      UPDATE repository.file SET fixity_checked_at = now(), fixity_state = 'ok', fixity_lease_until = NULL WHERE id = ${file.id}`);
    // Không ghi mỗi lần ok để bảng không phình; chỉ ghi khi ok gỡ một lần nghi hay lần báo hỏng trước.
    if (!wasFailing && !suspected) return;
    await this.log(tx, file, outcome, 2);
    if (wasFailing) {
      await tx.query(sql`
        INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object)
        VALUES ('fixity_check', 'success', 'Kiểm lại đạt: tệp đã đúng', 'file', ${file.id})`);
      await audit(tx, null, 'repository.file.fixity_cleared', `files/${file.id}`, { role: file.role, bucket: outcome.bucket });
    }
  }

  private async recordFailure(tx: Tx, file: Claimed, outcome: Outcome & { kind: 'mismatch' | 'missing' }, state: string, confirmed: boolean): Promise<void> {
    if (!confirmed) {
      // Lần đầu: có thể là lỗi đọc tạm. Giữ nguyên trạng thái, kiểm lại sau 1 giờ (xoá fixity_checked_at để thành việc gấp, lease giữ 1 giờ).
      await this.log(tx, file, outcome, 1);
      await tx.query(sql`
        UPDATE repository.file SET fixity_checked_at = NULL, fixity_lease_until = now() + interval '1 hour' WHERE id = ${file.id}`);
      return;
    }
    await this.log(tx, file, outcome, 2);
    // Tệp thủ thư đã chấp nhận mất thì không đổi lại trạng thái và không báo nữa.
    if (state === 'lost') {
      await tx.query(sql`UPDATE repository.file SET fixity_checked_at = now(), fixity_lease_until = NULL WHERE id = ${file.id}`);
      return;
    }
    await tx.query(sql`
      UPDATE repository.file SET fixity_state = ${outcome.kind}, fixity_checked_at = now(), fixity_lease_until = NULL WHERE id = ${file.id}`);
    if (state === outcome.kind) return; // kiểm lại vẫn hỏng như cũ: không báo lần nữa
    await tx.query(sql`
      INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object)
      VALUES ('fixity_check', 'failure', ${outcome.kind === 'mismatch' ? 'Mã băm SHA-256 khác bản ghi' : 'Không còn tệp trong kho'}, 'file', ${file.id})`);
    await audit(tx, null, 'repository.file.fixity_failed', `files/${file.id}`, { role: file.role, bucket: outcome.bucket, kind: outcome.kind });
    await emit(tx, 'vn.edu.unilib.file.fixity_failed.v1', `files/${file.id}`, { fileId: file.id, objectId: file.objectId, role: file.role, kind: outcome.kind });
    for (const personId of await this.holders(tx)) {
      await this.notifier.send({ personId, template: FAILED, data: { kind: outcome.kind }, ref: `files/${file.id}` });
    }
  }

  private async recordError(tx: Tx, file: Claimed, outcome: Outcome & { kind: 'error' }): Promise<number> {
    await this.log(tx, file, outcome, 1);
    const [state] = await tx.query<{ errors: number; alerted: boolean }>(sql`
      INSERT INTO preservation.setting (consecutive_errors) VALUES (1)
      ON CONFLICT (tenant_id) DO UPDATE SET consecutive_errors = setting.consecutive_errors + 1
      RETURNING consecutive_errors AS errors, storage_alert_at IS NOT NULL AS alerted`);
    const { errors, alerted } = state as { errors: number; alerted: boolean };
    if (errors >= STORAGE_ERRORS && !alerted) {
      await tx.query(sql`UPDATE preservation.setting SET storage_alert_at = now()`);
      await audit(tx, null, 'preservation.storage.unreachable', 'preservation/fixity', { bucket: outcome.bucket, errors });
      for (const personId of await this.holders(tx)) {
        await this.notifier.send({ personId, template: STORAGE, data: {}, ref: 'preservation/storage' });
      }
    }
    return errors;
  }

  private log(tx: Tx, file: Claimed, outcome: Outcome, attempt: 1 | 2): Promise<unknown> {
    const actual = 'actual' in outcome ? outcome.actual : null;
    return tx.query(sql`
      INSERT INTO preservation.fixity_check (file_id, bucket, outcome, attempt, expected_sha256, actual_sha256, bytes, duration_ms, detail)
      VALUES (${file.id}, ${outcome.bucket}, ${outcome.kind}, ${attempt}, ${file.sha256}, ${actual}, ${outcome.bytes}, ${outcome.ms},
              ${'detail' in outcome ? outcome.detail : null})`);
  }

  /** Người đang giữ vai trò `preservation`, còn hiệu lực. */
  private async holders(tx: Tx): Promise<string[]> {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT p.id FROM iam.role_grant g JOIN iam.person p ON (p.tenant_id, p.id) = (g.tenant_id, g.person_id)
       WHERE g.role = 'preservation' AND (g.expires_at IS NULL OR g.expires_at > now()) AND p.status = 'active'`);
    return rows.map(({ id }) => id);
  }
}
