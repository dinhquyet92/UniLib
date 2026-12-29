import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { BulkEditCatalog, type BulkRecord } from '../catalog/public/bulk-edit.js';
import { Features } from '../events/public/features.js';
import { applyOperations, CATALOGUE, currentOf, type Before, type Operation, parseOperations, revert, sameValues } from './operations.js';
import { KIND_MOVES } from './kinds.js';

export const FEATURE = 'bulk_edit';
export const LIMITS = {
  /** Số biểu ghi tối đa một lượt. */
  records: 5_000,
  /** Mỗi giao dịch của việc nền. */
  batch: 200,
  /** Trên số này, OAI-PMH sẽ kéo lại cả lô: nhắc và bắt xác nhận. */
  oaiWarning: 1_000,
  /** Số dòng "trước/sau" cho xem, chia thành các trang. */
  previewRows: 200,
  pageSize: 50,
  undoDays: 30,
};

type State = 'draft' | 'previewed' | 'applying' | 'applied' | 'undoing' | 'undone';
const STATUSES = ['staff', 'public', 'withdrawn'] as const;
type Status = (typeof STATUSES)[number];

interface EditRow {
  readonly id: string;
  readonly state: State;
  readonly createdBy: string | null;
  readonly selection: Record<string, unknown>;
  readonly operations: Operation[];
  readonly instanceIds: string[];
  readonly snapshot: Record<string, string> | null;
  readonly preview: Counts | null;
  readonly appliedBy: string | null;
  readonly undoneBy: string | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
}
interface Counts { total: number; changed: number; unchanged: number; errors: number }
export interface PreviewRow {
  readonly id: string;
  readonly title: string;
  readonly status: 'changed' | 'error';
  readonly message?: string;
  readonly changes: Record<string, { from: unknown; to: unknown }>;
}


/** Một biên mục viên toàn trường (không bị khoá vào một cơ sở): sửa hàng loạt chạm biểu ghi của mọi cơ sở. */
const mayBulkEdit = ({ roles }: Principal) => roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null);

const refuse = (code: string, message: string) => new ConflictException({ code, message });
/** Khoá khoá-giá-trị theo thứ tự, để so hai giá trị jsonb không bị lệch vì thứ tự khoá. */
const canon = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/**
 * Sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5): chọn, xem trước, áp theo lô, hoàn tác.
 * Chỉ sửa trường an toàn của danh mục thao tác; mọi biểu ghi ghi qua catalog/public/bulk-edit.ts.
 */
@Injectable()
export class BulkEdits {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
    @Inject(BulkEditCatalog) private readonly catalog: BulkEditCatalog,
  ) {}

  async options(user: Principal) {
    this.wide(user);
    if (!(await this.features.isOn(FEATURE))) return { enabled: false };
    return this.db.transaction(async (tx) => ({
      enabled: true, operations: CATALOGUE, kindMoves: KIND_MOVES, collections: await this.catalog.collections(tx), limits: LIMITS,
    }));
  }

  async list(user: Principal) {
    this.wide(user);
    if (!(await this.features.isOn(FEATURE))) return { enabled: false, edits: [] };
    const edits = await this.db.transaction((tx) => tx.query(sql`
      SELECT e.id, e.state, e.operations, e.preview, e.created_at AS "createdAt", e.finished_at AS "finishedAt",
             p.full_name AS "createdBy",
             (SELECT count(*)::int FROM preservation.bulk_change c WHERE (c.tenant_id, c.bulk_edit_id) = (e.tenant_id, e.id) AND c.state = 'applied') AS applied,
             (SELECT count(*)::int FROM preservation.bulk_change c WHERE (c.tenant_id, c.bulk_edit_id) = (e.tenant_id, e.id) AND c.state = 'undone') AS undone
        FROM preservation.bulk_edit e LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (e.tenant_id, e.created_by)
       ORDER BY e.created_at DESC, e.id DESC LIMIT 50`));
    return { enabled: true, edits };
  }

  async create(user: Principal, body: Record<string, unknown>) {
    await this.allowed(user);
    const by = actorOf(user);
    const parsed = parseOperations(body.operations);
    if ('errors' in parsed) throw invalid(parsed.errors);
    return this.db.transaction(async (tx) => {
      const wanted = [...new Set(parsed.operations.flatMap((op) => ('collectionId' in op ? [op.collectionId] : [])))];
      const found = await this.catalog.existingCollections(tx, wanted);
      const errors: Record<string, string> = {};
      parsed.operations.forEach((op, at) => {
        if ('collectionId' in op && !found.has(op.collectionId)) errors[`operations.${at}`] = 'Không có bộ sưu tập này';
      });
      if (Object.keys(errors).length) throw invalid(errors);
      const { ids, selection, unmatched } = await this.select(tx, body.selection);
      if (ids.length === 0) throw invalid({ selection: 'Chưa chọn được biểu ghi nào' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO preservation.bulk_edit (created_by, selection, operations, instance_ids)
        VALUES (${by}, ${JSON.stringify(selection)}, ${JSON.stringify(parsed.operations)}, ${ids}::uuid[]) RETURNING id`);
      const id = row!.id;
      await audit(tx, by, 'bulk.edit.created', `bulk-edits/${id}`, { records: ids.length, operations: parsed.operations, selection });
      return { id, state: 'draft' as const, count: ids.length, unmatched: unmatched.slice(0, 20), unmatchedCount: unmatched.length };
    });
  }

  /**
   * Tính trước/sau cho cả tập, không ghi gì vào biểu ghi. Trang 1 chốt `updated_at` của các biểu ghi sẽ đổi (ghi ở dòng
   * của lượt sửa, không ở danh mục): việc áp sau đó bỏ qua biểu ghi nào đã khác.
   */
  async preview(user: Principal, id: string, page: number) {
    await this.allowed(user);
    return this.db.transaction(async (tx) => {
      const edit = await this.load(tx, id);
      if (edit.state !== 'draft' && edit.state !== 'previewed') throw refuse('state', 'Lượt này đã áp dụng, không xem trước lại được');
      const counts: Counts = { total: edit.instanceIds.length, changed: 0, unchanged: 0, errors: 0 };
      const rows: PreviewRow[] = [];
      const snapshot: Record<string, string> = {};
      const from = (page - 1) * LIMITS.pageSize;
      const to = Math.min(from + LIMITS.pageSize, LIMITS.previewRows);
      for (let at = 0; at < edit.instanceIds.length; at += 500) {
        const slice = edit.instanceIds.slice(at, at + 500);
        const records = await this.catalog.read(tx, slice);
        for (const instance of slice) {
          const record = records.get(instance);
          const outcome = record ? applyOperations(record, edit.operations) : null;
          const shown = counts.changed + counts.errors;
          let row: PreviewRow | null = null;
          if (!record || outcome?.error) {
            counts.errors += 1;
            row = { id: instance, title: record?.title ?? '', status: 'error', message: outcome?.error ?? 'Biểu ghi đã bị xoá', changes: {} };
          } else if (outcome && Object.keys(outcome.after).length === 0) {
            counts.unchanged += 1;
          } else if (record && outcome) {
            counts.changed += 1;
            snapshot[instance] = record.updatedAt;
            row = { id: instance, title: record.title, status: 'changed', changes: diff(outcome.before, outcome.after) };
          }
          if (row && shown >= from && shown < to) rows.push(row);
        }
      }
      if (page === 1) {
        await tx.query(sql`
          UPDATE preservation.bulk_edit SET state = 'previewed', snapshot = ${JSON.stringify(snapshot)}, preview = ${JSON.stringify(counts)}, previewed_at = now()
           WHERE id = ${id}`);
      }
      const shownTotal = Math.min(counts.changed + counts.errors, LIMITS.previewRows);
      return {
        id, state: page === 1 ? ('previewed' as const) : edit.state, counts, rows, page,
        pages: Math.max(1, Math.ceil(shownTotal / LIMITS.pageSize)), shownMax: LIMITS.previewRows,
        oaiWarning: counts.changed > LIMITS.oaiWarning, oaiWarningAt: LIMITS.oaiWarning,
      };
    });
  }

  async apply(user: Principal, id: string, body: Record<string, unknown>) {
    await this.allowed(user);
    const by = actorOf(user);
    return this.db.transaction(async (tx) => {
      const edit = await this.load(tx, id);
      if (edit.state !== 'previewed' || !edit.preview || !edit.snapshot) throw refuse('state', 'Hãy xem trước lượt này trước khi áp dụng');
      const changed = edit.preview.changed;
      if (changed === 0) throw refuse('nothing', 'Không có biểu ghi nào cần sửa');
      const confirm = typeof body.confirm === 'string' ? Number(body.confirm.replace(/[.,\s]/g, '')) : body.confirm;
      if (confirm !== changed) throw invalid({ confirm: `Hãy gõ đúng số biểu ghi sẽ sửa: ${changed.toLocaleString('vi')}` });
      if (changed > LIMITS.oaiWarning && body.acknowledgeOai !== true) {
        throw invalid({ acknowledgeOai: 'Lượt này làm hệ thống LMS kéo lại hàng loạt biểu ghi qua OAI-PMH; hãy xác nhận đã biết' });
      }
      const [moved] = await tx.query(sql`
        UPDATE preservation.bulk_edit SET state = 'applying', applied_by = ${by}, applied_at = now()
         WHERE id = ${id} AND state = 'previewed' RETURNING 1`);
      if (!moved) throw refuse('state', 'Lượt này vừa được người khác áp dụng');
      // Biểu ghi đã bị xoá từ lúc xem trước thì không còn gì để sửa: bỏ qua, ghi số đó vào audit.
      const queued = await tx.query(sql`
        INSERT INTO preservation.bulk_change (bulk_edit_id, instance_id, seen_at)
        SELECT ${id}, s.key::uuid, s.value::timestamptz FROM jsonb_each_text(${JSON.stringify(edit.snapshot)}::jsonb) s
          JOIN catalog.instance i ON i.id = s.key::uuid RETURNING 1`);
      await audit(tx, by, 'bulk.edit.queued', `bulk-edits/${id}`, { records: queued.length, deleted: changed - queued.length, operations: edit.operations });
      return this.view(tx, id);
    });
  }

  async undo(user: Principal, id: string) {
    await this.allowed(user);
    const by = actorOf(user);
    return this.db.transaction(async (tx) => {
      const edit = await this.load(tx, id);
      if (edit.state !== 'applied') throw refuse('state', 'Chỉ hoàn tác được lượt đã áp dụng xong');
      const [window] = await tx.query<{ open: boolean }>(sql`
        SELECT finished_at + make_interval(days => ${LIMITS.undoDays}) > now() AS open FROM preservation.bulk_edit WHERE id = ${id}`);
      if (!window?.open) throw refuse('expired', `Đã quá ${LIMITS.undoDays} ngày, không hoàn tác được nữa`);
      const [moved] = await tx.query(sql`
        UPDATE preservation.bulk_edit SET state = 'undoing', undone_by = ${by} WHERE id = ${id} AND state = 'applied' RETURNING 1`);
      if (!moved) throw refuse('state', 'Lượt này vừa được người khác hoàn tác');
      await audit(tx, by, 'bulk.edit.undo_queued', `bulk-edits/${id}`, {});
      return this.view(tx, id);
    });
  }

  async get(user: Principal, id: string) {
    this.wide(user);
    return this.db.transaction(async (tx) => {
      await this.load(tx, id);
      return this.view(tx, id);
    });
  }

  /** Mỗi lượt gọi làm tối đa một lô cho một lượt sửa; trả số biểu ghi vừa xử lý, 0 là hết việc. Hai worker không giẫm nhau (SKIP LOCKED). */
  @BackgroundJob({ name: 'Áp sửa metadata hàng loạt', everyMs: 15_000, scope: 'tenant', drain: true })
  work(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [edit] = await tx.query<EditRow>(sql`
        SELECT id, state, created_by AS "createdBy", selection, operations, instance_ids AS "instanceIds", snapshot, preview,
               applied_by AS "appliedBy", undone_by AS "undoneBy", finished_at AS "finishedAt", created_at AS "createdAt" FROM preservation.bulk_edit WHERE state IN ('applying','undoing')
         ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!edit) return 0;
      const undoing = edit.state === 'undoing';
      const todo = await tx.query<{ id: string; seen: string; before: Before | null; after: Before | null; appliedAt: Date | null }>(sql`
        SELECT instance_id AS id, seen_at::text AS seen, before, after, applied_at AS "appliedAt"
          FROM preservation.bulk_change WHERE bulk_edit_id = ${edit.id} AND state = ${undoing ? 'applied' : 'pending'}
         ORDER BY instance_id LIMIT ${LIMITS.batch}`);
      if (todo.length === 0) {
        await tx.query(sql`
          UPDATE preservation.bulk_edit SET state = ${undoing ? 'undone' : 'applied'},
                 finished_at = CASE WHEN ${undoing} THEN finished_at ELSE now() END, undone_at = CASE WHEN ${undoing} THEN now() ELSE undone_at END
           WHERE id = ${edit.id}`);
        await audit(tx, (undoing ? edit.undoneBy : edit.appliedBy), undoing ? 'bulk.edit.undone' : 'bulk.edit.finished', `bulk-edits/${edit.id}`, {});
        return 1;
      }
      const records = await this.catalog.read(tx, todo.map(({ id }) => id));
      const later = undoing ? await this.later(tx, edit.id, todo.map(({ id }) => id)) : new Set<string>();
      const tally = { applied: 0, unchanged: 0, conflict: 0, error: 0, undone: 0, undo_conflict: 0 };
      for (const change of todo) {
        const record = records.get(change.id);
        const result = undoing
          ? await this.undoOne(tx, edit, change, record, later.has(change.id))
          : await this.applyOne(tx, edit, change, record);
        tally[result.state] += 1;
        await tx.query(sql`
          UPDATE preservation.bulk_change
             SET state = ${result.state}, before = ${result.before ? JSON.stringify(result.before) : null}::jsonb,
                 after = ${result.after ? JSON.stringify(result.after) : null}::jsonb, message = ${result.message ?? null},
                 applied_at = ${result.state === 'applied' ? new Date() : change.appliedAt}, undone_at = ${result.state === 'undone' ? new Date() : null}
           WHERE bulk_edit_id = ${edit.id} AND instance_id = ${change.id}`);
      }
      await audit(tx, undoing ? edit.undoneBy : edit.appliedBy, undoing ? 'bulk.edit.undo_batch' : 'bulk.edit.applied', `bulk-edits/${edit.id}`, {
        bulkEditId: edit.id, records: todo.length, ...tally, ...(!undoing && { operations: edit.operations }),
      });
      return todo.length;
    });
  }

  private async applyOne(tx: Tx, edit: EditRow, change: { id: string; seen: string }, record: BulkRecord | undefined): Promise<Result> {
    if (!record) return { state: 'error', message: 'Biểu ghi đã bị xoá' };
    const outcome = applyOperations(record, edit.operations);
    if (outcome.error) return { state: 'error', message: outcome.error };
    if (Object.keys(outcome.after).length === 0) return { state: 'unchanged' };
    return this.guarded(tx, async () => {
      const written = await this.catalog.write(tx, change.id, change.seen, outcome.write, {
        actorId: edit.appliedBy, action: 'catalog.instance.bulk_edit', detail: { bulkEditId: edit.id, changes: diff(outcome.before, outcome.after) },
      });
      if (written === 'conflict') return { state: 'conflict', message: 'Biểu ghi đã được sửa sau khi xem trước, nên bỏ qua' };
      if (written === 'missing') return { state: 'error', message: 'Biểu ghi đã bị xoá' };
      return { state: 'applied', before: outcome.before, after: outcome.after };
    }, 'error');
  }

  private async undoOne(
    tx: Tx, edit: EditRow, change: { id: string; before: Before | null; after: Before | null }, record: BulkRecord | undefined, superseded: boolean,
  ): Promise<Result> {
    const [before, after] = [change.before ?? {}, change.after ?? {}];
    const keep = { before, after };
    if (!record) return { state: 'undo_conflict', message: 'Biểu ghi đã bị xoá', ...keep };
    if (superseded) return { state: 'undo_conflict', message: 'Đã có lượt sửa hàng loạt khác sau lượt này', ...keep };
    const now = currentOf(record, Object.keys(after));
    if (Object.keys(after).some((field) => !sameValues(canon((now as Record<string, unknown>)[field]), canon((after as Record<string, unknown>)[field])))) {
      return { state: 'undo_conflict', message: 'Biểu ghi đã được sửa tiếp sau lượt này, nên giữ nguyên', ...keep };
    }
    return this.guarded(tx, async () => {
      const written = await this.catalog.write(tx, change.id, record.updatedAt, revert(record, before), {
        actorId: edit.undoneBy, action: 'catalog.instance.bulk_undo', detail: { bulkEditId: edit.id, changes: diff(after, before) },
      });
      if (written !== 'conflict' && written !== 'missing') return { state: 'undone', ...keep };
      return { state: 'undo_conflict', message: written === 'missing' ? 'Biểu ghi đã bị xoá' : 'Biểu ghi vừa được người khác sửa', ...keep };
    }, 'undo_conflict', keep);
  }

  /** Một biểu ghi hỏng không làm hỏng cả lô: hoàn tác riêng phần của nó rồi ghi lỗi. */
  private async guarded(tx: Tx, run: () => Promise<Result>, failed: ChangeState, keep: object = {}): Promise<Result> {
    await tx.query(sql`SAVEPOINT bulk_one`);
    try {
      const result = await run();
      await tx.query(sql`RELEASE SAVEPOINT bulk_one`);
      return result;
    } catch (error) {
      await tx.query(sql`ROLLBACK TO SAVEPOINT bulk_one`);
      return { state: failed, message: `Không ghi được: ${String((error as Error)?.message ?? error).slice(0, 200)}`, ...keep };
    }
  }

  /** Biểu ghi nào đã có một lượt sửa hàng loạt khác, áp sau lượt này (chưa hoàn tác). */
  private async later(tx: Tx, editId: string, ids: readonly string[]): Promise<Set<string>> {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT c.instance_id AS id FROM preservation.bulk_change c
        JOIN preservation.bulk_change mine ON (mine.tenant_id, mine.instance_id) = (c.tenant_id, c.instance_id)
       WHERE mine.bulk_edit_id = ${editId} AND mine.instance_id = ANY (${[...ids]}::uuid[])
         AND c.bulk_edit_id <> ${editId} AND c.state = 'applied' AND c.applied_at > mine.applied_at`);
    return new Set(rows.map(({ id }) => id));
  }

  private async select(tx: Tx, raw: unknown): Promise<{ ids: string[]; selection: object; unmatched: string[] }> {
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (input.ids !== undefined) {
      const text = Array.isArray(input.ids) ? input.ids.join('\n') : input.ids;
      if (typeof text !== 'string' || text.includes('\u0000')) throw invalid({ selection: 'Danh sách mã không hợp lệ' });
      const tokens = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
      if (tokens.length > LIMITS.records * 2) throw invalid({ selection: `Dán nhiều quá: tối đa ${LIMITS.records.toLocaleString('vi')} biểu ghi một lượt` });
      const { ids, unmatched } = await this.catalog.resolve(tx, tokens);
      if (ids.length > LIMITS.records) throw invalid({ selection: `Chọn nhiều quá: tối đa ${LIMITS.records.toLocaleString('vi')} biểu ghi một lượt` });
      return { ids, unmatched, selection: { by: 'list', tokens: tokens.length, unmatched: unmatched.length } };
    }
    const q = typeof input.q === 'string' ? input.q.trim().slice(0, 200) : '';
    const status = STATUSES.includes(input.status as Status) ? (input.status as Status) : null;
    const ids = await this.catalog.select(q, status, LIMITS.records);
    if (!ids) throw invalid({ selection: `Chọn nhiều quá: tối đa ${LIMITS.records.toLocaleString('vi')} biểu ghi một lượt, hãy thu hẹp bộ lọc` });
    return { ids, unmatched: [], selection: { by: 'filter', q, status } };
  }

  private wide(user: Principal) {
    if (!mayBulkEdit(user)) throw new ForbiddenException({ code: 'library_wide_only', message: 'Chỉ biên mục viên toàn trường mới sửa hàng loạt' });
  }

  private async allowed(user: Principal) {
    this.wide(user);
    if (!(await this.features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng sửa metadata hàng loạt đang tắt. Quản trị trường bật ở mục Tính năng.');
  }

  private async load(tx: Tx, id: string): Promise<EditRow> {
    const [edit] = await tx.query<EditRow>(sql`SELECT id, state, created_by AS "createdBy", selection, operations, instance_ids AS "instanceIds", snapshot, preview,
               applied_by AS "appliedBy", undone_by AS "undoneBy", finished_at AS "finishedAt", created_at AS "createdAt" FROM preservation.bulk_edit WHERE id = ${id}`);
    if (!edit) throw new NotFoundException();
    return edit;
  }

  private async view(tx: Tx, id: string) {
    const edit = await this.load(tx, id);
    const rows = await tx.query<{ state: string; n: number }>(sql`
      SELECT state, count(*)::int AS n FROM preservation.bulk_change WHERE bulk_edit_id = ${id} GROUP BY state`);
    const counts = Object.fromEntries(['pending', 'applied', 'unchanged', 'conflict', 'error', 'undone', 'undo_conflict'].map((state) => [state, 0]));
    for (const { state, n } of rows) counts[state] = n;
    const problems = await tx.query(sql`
      SELECT c.instance_id AS id, i.title, c.state, c.message FROM preservation.bulk_change c
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (c.tenant_id, c.instance_id)
       WHERE c.bulk_edit_id = ${id} AND c.state IN ('conflict','error','undo_conflict') ORDER BY c.state, c.instance_id LIMIT 200`);
    const [window] = await tx.query<{ until: Date | null }>(sql`
      SELECT finished_at + make_interval(days => ${LIMITS.undoDays}) AS until FROM preservation.bulk_edit WHERE id = ${id}`);
    const until = window?.until ?? null;
    const [who] = await tx.query<{ name: string | null }>(sql`SELECT full_name AS name FROM iam.person WHERE id = ${edit.createdBy}`);
    return {
      id, state: edit.state, createdAt: edit.createdAt, createdBy: who?.name ?? null, selection: edit.selection, operations: edit.operations,
      total: edit.instanceIds.length, preview: edit.preview, counts, problems,
      undoUntil: until, canUndo: edit.state === 'applied' && counts.applied! > 0 && until !== null && until.getTime() > Date.now(),
    };
  }
}

type ChangeState = 'applied' | 'unchanged' | 'conflict' | 'error' | 'undone' | 'undo_conflict';
interface Result {
  readonly state: ChangeState;
  readonly message?: string;
  readonly before?: Before;
  readonly after?: Before;
}

const diff = (before: Before, after: Before) =>
  Object.fromEntries(Object.keys(after).map((field) => [field, { from: (before as Record<string, unknown>)[field], to: (after as Record<string, unknown>)[field] }]));
