import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';
import { FEATURE } from './fixity.js';
import { DEFAULTS, loadSettings, parseSettings, saveSettings, type Settings, windowSeconds } from './settings.js';

const PAGE = 50;
const EXPORT_LIMIT = 20_000;
export const FAILURE_STATES = ['mismatch', 'missing', 'lost', 'error'] as const;
export type FailureState = (typeof FAILURE_STATES)[number];
export const ACTIONS = ['restored', 'reprocessed', 'accepted_loss'] as const;
export type Action = (typeof ACTIONS)[number];
type Cell = string | number | null;
/** UTF-8 có BOM để Excel mở đúng dấu; ô bắt đầu bằng = + - @ bị Excel coi là công thức nên thêm dấu nháy. */
const csv = (rows: readonly (readonly Cell[])[]): string => `\ufeff${rows.map((row) => row.map((cell) => {
  const text = cell === null ? '' : String(cell);
  const safe = typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",;\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}).join(',')).join('\r\n')}\r\n`;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface Failure {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly role: 'original' | 'reading';
  readonly bucket: 'originals' | 'serving';
  readonly state: FailureState;
  readonly detectedAt: string | null;
  /** Đã kiểm lại sau lần đầu thấy lỗi (hoặc đang chờ worker kiểm lại). */
  readonly rechecked: boolean;
  readonly recheckPending: boolean;
  readonly resolution: { readonly action: Action; readonly reason: string; readonly by: string | null; readonly at: string } | null;
}

const feature = (): never => {
  throw new ConflictException({ code: 'feature_off', message: 'Tính năng bảo quản đang tắt.' });
};

/** Số liệu, danh sách và thao tác tay của màn hình Báo cáo toàn vẹn tệp. Không đọc kho: việc đó chỉ worker làm. */
export class FixityReport {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  async summary() {
    if (!(await this.features.isOn(FEATURE))) return { enabled: false as const };
    return this.db.transaction(async (tx) => {
      const settings = await loadSettings(tx);
      const [n] = await tx.query<{
        total: number; checked: number; unchecked: number; mismatch: number; missing: number; lost: number; uncheckedBytes: number; oldest: string | null; urgent: number;
      }>(sql`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE fixity_checked_at >= now() - make_interval(days => ${settings.intervalDays}))::int AS checked,
               count(*) FILTER (WHERE fixity_checked_at IS NULL OR fixity_checked_at < now() - make_interval(days => ${settings.intervalDays}))::int AS unchecked,
               count(*) FILTER (WHERE fixity_state = 'mismatch')::int AS mismatch,
               count(*) FILTER (WHERE fixity_state = 'missing')::int AS missing,
               count(*) FILTER (WHERE fixity_state = 'lost')::int AS lost,
               coalesce(sum(byte_size) FILTER (WHERE fixity_checked_at IS NULL OR fixity_checked_at < now() - make_interval(days => ${settings.intervalDays})), 0)::float8 AS "uncheckedBytes",
               min(coalesce(fixity_checked_at, created_at)) AS oldest,
               count(*) FILTER (WHERE fixity_checked_at IS NULL AND fixity_state <> 'unchecked')::int AS urgent
          FROM repository.file WHERE role IN ('original','reading') AND scan_status = 'clean'`);
      const [e] = await tx.query<{ errors: number }>(sql`
        SELECT count(DISTINCT c.file_id)::int AS errors FROM preservation.fixity_check c
          JOIN repository.file f ON (f.tenant_id, f.id) = (c.tenant_id, c.file_id)
         WHERE c.outcome = 'error' AND c.checked_at > now() - interval '24 hours' AND f.fixity_state NOT IN ('mismatch','missing','lost')`);
      const counts = n as NonNullable<typeof n>;
      // Mỗi đêm kiểm được bấy nhiêu byte; ước thời gian xong lượt kiểm còn lại theo cài đặt hiện tại.
      const perDay = settings.maxMbps * 1_000_000 * windowSeconds(settings);
      return {
        enabled: true as const,
        total: counts.total,
        checkedInCycle: counts.checked,
        percentChecked: counts.total ? Math.round((counts.checked / counts.total) * 1000) / 10 : 100,
        unchecked: counts.unchecked,
        mismatch: counts.mismatch,
        missing: counts.missing,
        lost: counts.lost,
        readErrors: e?.errors ?? 0,
        recheckPending: counts.urgent,
        oldestCheckAt: counts.oldest,
        etaDays: counts.uncheckedBytes > 0 ? Math.ceil(counts.uncheckedBytes / perDay) : 0,
        lastRunAt: settings.lastRunAt,
        lastRunFiles: settings.lastRunFiles,
        storageUnreachableSince: settings.storageAlertAt,
        settings: pick(settings),
      };
    });
  }

  async failures(state: FailureState | null, after: string | null) {
    if (!(await this.features.isOn(FEATURE))) return { enabled: false as const };
    if (state !== null && !FAILURE_STATES.includes(state)) throw invalid({ state: 'Chọn mismatch, missing, lost hoặc error' });
    if (after !== null && !UUID.test(after)) throw invalid({ cursor: 'Mã trang không hợp lệ' });
    return this.db.transaction(async (tx) => {
      const rows = await this.list(tx, state, after, PAGE + 1);
      const page = rows.slice(0, PAGE);
      return { enabled: true as const, failures: page, next: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null };
    });
  }

  /** CSV cho thủ thư: không có nhan đề, chỉ mã. */
  async exportCsv(): Promise<string> {
    await this.mustBeOn();
    const rows = await this.db.transaction((tx) => this.list(tx, null, null, EXPORT_LIMIT));
    return csv([['Mã tệp', 'Mã tài liệu số', 'Vai trò', 'Bucket', 'Tình trạng', 'Phát hiện lúc', 'Đã kiểm lại', 'Cách xử lý', 'Lý do xử lý', 'Mã người xử lý'],
      ...rows.map((r) => [r.id, r.objectId, r.role, r.bucket, r.state, r.detectedAt ?? '', r.rechecked ? 'có' : 'chưa',
        r.resolution?.action ?? '', r.resolution?.reason ?? '', r.resolution?.by ?? ''])]);
  }

  /**
   * Danh sách tệp có vấn đề. state null: mismatch, missing và lost. `error` lấy từ nhật ký (lần đọc kho lỗi trong 24 giờ qua) vì
   * lỗi đọc không đổi trạng thái của tệp.
   */
  private async list(tx: Tx, state: FailureState | null, after: string | null, limit: number): Promise<Failure[]> {
    const rows = await tx.query<Omit<Failure, 'resolution'> & { resAction: Action | null; resReason: string | null; resBy: string | null; resAt: string | null; resDetail: string | null }>(sql`
      SELECT f.id, f.digital_object_id AS "objectId", o.instance_id AS "instanceId", i.title, f.role,
             CASE f.role WHEN 'original' THEN 'originals' ELSE 'serving' END AS bucket,
             CASE WHEN f.fixity_state IN ('mismatch','missing','lost') THEN f.fixity_state ELSE 'error' END AS state,
             (SELECT min(c.checked_at) FROM preservation.fixity_check c
               WHERE c.file_id = f.id AND c.outcome <> 'ok'
                 AND c.checked_at > coalesce((SELECT max(x.checked_at) FROM preservation.fixity_check x WHERE x.file_id = f.id AND x.outcome = 'ok'), '-infinity')) AS "detectedAt",
             EXISTS (SELECT FROM preservation.fixity_check c WHERE c.file_id = f.id AND c.attempt = 2 AND c.outcome <> 'ok'
                      AND c.checked_at > coalesce((SELECT max(x.checked_at) FROM preservation.fixity_check x WHERE x.file_id = f.id AND x.outcome = 'ok'), '-infinity'))
               AND f.fixity_checked_at IS NOT NULL AS rechecked,
             f.fixity_checked_at IS NULL AND f.fixity_state <> 'unchecked' AS "recheckPending",
             r.outcome_detail AS "resDetail", r.event_at AS "resAt", p.full_name AS "resBy"
        FROM repository.file f
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
        LEFT JOIN LATERAL (SELECT e.outcome_detail, e.event_at, e.agent_id FROM preservation.event e
                            WHERE e.linking_object = f.id AND e.event_type = 'fixity_resolve' ORDER BY e.event_at DESC, e.id DESC LIMIT 1) r ON true
        LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (f.tenant_id, r.agent_id)
       WHERE f.role IN ('original','reading')
         AND CASE WHEN ${state}::text IS NULL THEN f.fixity_state IN ('mismatch','missing','lost')
                  WHEN ${state}::text = 'error' THEN f.fixity_state NOT IN ('mismatch','missing','lost') AND EXISTS (
                         SELECT FROM preservation.fixity_check c WHERE c.file_id = f.id AND c.outcome = 'error' AND c.checked_at > now() - interval '24 hours')
                  ELSE f.fixity_state = ${state}::text END
         AND (${after}::uuid IS NULL OR f.id > ${after}::uuid)
       ORDER BY f.id LIMIT ${limit}`);
    return rows.map(({ resDetail, resAt, resBy, resAction: _a, resReason: _r, ...row }) => {
      const [action, ...reason] = (resDetail ?? '').split(': ');
      const resolved = resDetail && resAt && ACTIONS.includes(action as Action) && (row.detectedAt === null || new Date(resAt).getTime() >= new Date(row.detectedAt).getTime());
      return { ...row, resolution: resolved ? { action: action as Action, reason: reason.join(': '), by: resBy, at: resAt } : null };
    });
  }

  /** Xoá fixity_checked_at để worker kiểm lại ngay (không chờ cửa sổ giờ). */
  async recheck(fileId: string, by: string): Promise<{ readonly queued: true }> {
    await this.mustBeOn();
    return this.db.transaction(async (tx) => {
      const [file] = await tx.query<{ state: string }>(sql`
        SELECT fixity_state AS state FROM repository.file WHERE id = ${fileId} AND role IN ('original','reading') FOR UPDATE`);
      if (!file) throw new NotFoundException('Không có tệp này');
      if (file.state === 'unchecked') {
        throw new ConflictException({ code: 'not_checked_yet', message: 'Tệp chưa được kiểm lần đầu, việc kiểm sẽ tự làm tới lượt.' });
      }
      await tx.query(sql`UPDATE repository.file SET fixity_checked_at = NULL, fixity_lease_until = NULL WHERE id = ${fileId}`);
      await audit(tx, by, 'repository.file.fixity_recheck', `files/${fileId}`, { state: file.state });
      return { queued: true as const };
    });
  }

  /** Thủ thư ghi cách đã xử lý. `restored` và `reprocessed` vẫn chờ worker kiểm lại mới hết báo hỏng; `accepted_loss` đánh dấu mất. */
  async resolve(fileId: string, body: Record<string, unknown>, by: string): Promise<{ readonly state: string }> {
    await this.mustBeOn();
    const action = body.action;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const errors: Record<string, string> = {};
    if (!ACTIONS.includes(action as Action)) errors.action = 'Chọn đã khôi phục, đã dựng lại hoặc chấp nhận mất';
    if (!reason) errors.reason = 'Hãy ghi lý do hoặc cách đã làm';
    else if (reason.length > 1000) errors.reason = 'Tối đa 1.000 ký tự';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [file] = await tx.query<{ state: string; role: string }>(sql`
        SELECT fixity_state AS state, role FROM repository.file WHERE id = ${fileId} AND role IN ('original','reading') FOR UPDATE`);
      if (!file) throw new NotFoundException('Không có tệp này');
      if (!['mismatch', 'missing'].includes(file.state)) {
        throw new HttpException({ code: 'not_failed', message: 'Tệp này không đang bị báo hỏng.' }, 409);
      }
      if (action === 'reprocessed' && file.role !== 'reading') {
        throw invalid({ action: 'Chỉ bản đọc dựng lại được từ bản gốc; bản gốc cần khôi phục từ bản sao lưu' });
      }
      await tx.query(sql`
        INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object, agent_kind, agent_id)
        VALUES ('fixity_resolve', ${action === 'accepted_loss' ? 'failure' : 'success'}, ${`${action}: ${reason}`}, 'file', ${fileId}, 'person', ${by})`);
      await audit(tx, by, `repository.file.fixity_${action}`, `files/${fileId}`, { role: file.role, from: file.state, reason });
      if (action === 'accepted_loss') {
        await tx.query(sql`UPDATE repository.file SET fixity_state = 'lost', fixity_checked_at = now(), fixity_lease_until = NULL WHERE id = ${fileId}`);
        return { state: 'lost' };
      }
      await tx.query(sql`UPDATE repository.file SET fixity_checked_at = NULL, fixity_lease_until = NULL WHERE id = ${fileId}`);
      return { state: file.state };
    });
  }

  async settings() {
    return this.db.transaction(async (tx) => {
      const s = await loadSettings(tx);
      return { enabled: await this.features.isOn(FEATURE), settings: pick(s), defaults: DEFAULTS };
    });
  }

  async saveSettings(body: Record<string, unknown>, by: string): Promise<Settings> {
    await this.mustBeOn();
    const settings = parseSettings(body);
    await this.db.transaction(async (tx) => {
      await saveSettings(tx, settings, by);
      await audit(tx, by, 'preservation.setting.updated', 'preservation', { ...settings });
    });
    return settings;
  }

  private async mustBeOn() {
    if (!(await this.features.isOn(FEATURE))) feature();
  }
}

const pick = ({ windowStartHour, windowEndHour, maxMbps, intervalDays }: Settings): Settings => ({ windowStartHour, windowEndHour, maxMbps, intervalDays });
