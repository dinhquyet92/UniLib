import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { type Applied, CourseSync, CsvError } from '../course/public/sync.js';
import { PeopleSync, type PeoplePlan } from './people.js';
import { readPeople } from './people-csv.js';
import { type PeopleFeed, type SisBatch, SisFeed } from './public/feed.js';

const SHOWN_LINES = 500;
const SHOWN_PROBLEMS = 20;
const KEEP_DAYS = 90;

export type PeoplePreview = Omit<PeoplePlan, 'write'> & { readonly digest: string; readonly hidden: number };
interface Outcome {
  readonly status: 'done' | 'blocked' | 'failed';
  readonly summary: Readonly<Record<string, number>>;
  readonly problems: readonly string[];
}
interface Origin {
  readonly kind: SisBatch['kind'];
  readonly source: 'upload' | SisFeed['source'];
  readonly name: string;
  readonly version: string;
}

/**
 * Áp dữ liệu Quản lý đào tạo vào UniLib: tệp người học tải lên bằng tay, và mọi thứ cổng SisFeed đưa tới. Mỗi bản dữ liệu là
 * một giao dịch, cùng với dòng sis.run ghi lại kết quả của nó.
 */
@Injectable()
export class SisSync {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SisFeed) private readonly feed: SisFeed,
    @Inject(PeopleSync) private readonly people: PeopleSync,
    @Inject(CourseSync) private readonly courses: CourseSync,
  ) {}

  async preview(data: Buffer, complete: boolean): Promise<PeoplePreview> {
    const feed = readUpload(data);
    const { write: _, lines, ...plan } = await this.db.transaction((tx) => this.people.plan(tx, feed, complete));
    // Tệp đầy đủ phần lớn là dòng không đổi; chỉ gửi về dòng cần đọc, lỗi trước.
    const shown = lines.filter(({ status, warnings }) => status !== 'same' || warnings.length)
      .sort((a, b) => Number(b.status === 'error') - Number(a.status === 'error') || a.line - b.line).slice(0, SHOWN_LINES);
    return { ...plan, lines: shown, hidden: lines.length - shown.length, digest: digestOf(data, complete) };
  }

  async upload(data: Buffer, options: { digest: string; name: string; complete: boolean; confirm: boolean }, user: Principal) {
    const { name, complete, confirm } = options;
    const version = digestOf(data, complete);
    if (version !== options.digest) throw invalid({ file: 'Tệp hoặc lựa chọn đã thay đổi sau khi xem trước. Hãy xem trước lại.' });
    const by = actorOf(user);
    const feed = readUpload(data);
    return this.db.transaction(async (tx) => {
      if (!(await this.lock(tx))) throw new ConflictException({ code: 'busy', message: 'Đang có một lần đồng bộ khác chạy. Hãy thử lại sau ít phút.' });
      const outcome = await this.applyPeople(tx, feed, complete, confirm);
      if (outcome.status === 'blocked') {
        throw new ConflictException({ code: 'confirm', message: 'Lần nhập này cho nhiều người ngừng hoạt động. Hãy kiểm tra lại rồi tích ô xác nhận.' });
      }
      const id = await this.record(tx, { kind: 'people', source: 'upload', name, version }, outcome, by);
      return { id, summary: outcome.summary };
    });
  }

  recent() {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT r.id, r.kind, r.source, r.name, r.status, r.summary, r.problems, r.created_at AS "createdAt", p.full_name AS by,
               a.full_name AS "approvedBy", r.approved_at AS "approvedAt",
               r.status = 'blocked' AND r.approved_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM sis.run n WHERE (n.kind, n.name, n.source) = (r.kind, r.name, r.source) AND n.id > r.id) AS waiting
          FROM sis.run r LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.created_by)
          LEFT JOIN iam.person a ON (a.tenant_id, a.id) = (r.tenant_id, r.approved_by)
         ORDER BY r.id DESC LIMIT 30`));
  }

  /** Cho chạy đúng bản dữ liệu đã bị cầu dao chặn. Worker chạy nó ở lượt kế tiếp; tệp đã đổi thì lần duyệt này không còn nghĩa. */
  async approve(id: string, user: Principal): Promise<void> {
    const by = actorOf(user);
    await this.db.transaction(async (tx) => {
      const [run] = await tx.query<{ kind: string; name: string; summary: object }>(sql`
        SELECT kind, name, summary FROM sis.run WHERE id = ${id} AND status = 'blocked'`);
      if (!run) throw new NotFoundException();
      const [done] = await tx.query(sql`
        UPDATE sis.run r SET approved_by = ${by}, approved_at = now()
         WHERE id = ${id} AND approved_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM sis.run n WHERE (n.kind, n.name, n.source) = (r.kind, r.name, r.source) AND n.id > r.id)
        RETURNING 1 AS ok`);
      if (!done) throw new ConflictException({ code: 'outdated', message: 'Lần này đã được duyệt, hoặc đã có bản dữ liệu mới hơn.' });
      await audit(tx, by, 'sis.run.approved', id, run);
    });
  }

  @BackgroundJob({ name: 'Đồng bộ Quản lý đào tạo', everyMs: 5 * 60_000, scope: 'tenant' })
  async poll(signal: AbortSignal): Promise<void> {
    for await (const batch of this.feed.batches()) {
      if (signal.aborted) return;
      await this.apply(batch);
    }
  }

  @BackgroundJob({ name: 'Xoá nhật ký đồng bộ cũ', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async purge(): Promise<void> {
    // Giữ dòng mới nhất của mỗi luồng: mất nó thì tệp cũ nằm sẵn trong thư mục bị áp lại.
    await this.db.transaction((tx) => tx.query(sql`
      DELETE FROM sis.run r WHERE created_at < now() - ${KEEP_DAYS} * interval '1 day'
         AND EXISTS (SELECT 1 FROM sis.run n WHERE (n.kind, n.name, n.source) = (r.kind, r.name, r.source) AND n.id > r.id)`));
  }

  private async apply(batch: SisBatch): Promise<void> {
    const origin: Origin = { kind: batch.kind, source: this.feed.source, name: batch.name, version: batch.version };
    if (!(await this.db.transaction((tx) => this.due(tx, origin)))) return;
    // Đọc ngoài giao dịch. Bản dữ liệu hỏng thì ghi lại rồi chờ bản mới; lỗi khác để việc nền báo và thử lại.
    const read = await Promise.resolve().then(() => batch.read()).catch((error: unknown) => {
      if (error instanceof CsvError) return error;
      throw error;
    });
    await this.db.transaction(async (tx) => {
      const due = (await this.lock(tx)) && (await this.due(tx, origin)); // worker khác vừa làm xong
      if (!due) return;
      let outcome: Outcome;
      if (read instanceof CsvError) outcome = { status: 'failed', summary: {}, problems: [read.message] };
      else if (batch.kind === 'people') outcome = await this.applyPeople(tx, read as PeopleFeed, batch.complete, due.approved);
      else outcome = courseOutcome(await this.courses.apply(batch.kind, read, { fileName: batch.name, confirm: due.approved, actor: null }));
      await this.record(tx, origin, outcome, null);
    });
  }

  /** null: bản này đã xử lý, hoặc đang chờ duyệt. */
  private async due(tx: Tx, { kind, source, name, version }: Origin): Promise<{ approved: boolean } | null> {
    const [last] = await tx.query<{ id: string; version: string; approved: boolean; redo: boolean }>(sql`
      SELECT id, version, approved_at IS NOT NULL AS approved,
             -- Danh sách lớp tới trước tệp lớp thì có dòng lỗi "chưa có lớp": có tệp lớp mới thì làm lại.
             r.kind = 'enrolments' AND (r.summary->>'error')::int > 0 AND r.status = 'done'
               AND EXISTS (SELECT 1 FROM sis.run s WHERE s.kind = 'sections' AND s.status = 'done' AND s.id > r.id) AS redo
        FROM sis.run r WHERE kind = ${kind} AND source = ${source} AND name = ${name} ORDER BY id DESC LIMIT 1`);
    if (!last || last.version !== version || last.redo) return { approved: false };
    return last.approved ? { approved: true } : null;
  }

  private async applyPeople(tx: Tx, feed: PeopleFeed, complete: boolean, confirm: boolean): Promise<Outcome> {
    const plan = await this.people.plan(tx, feed, complete);
    const { summary } = plan;
    if (plan.needsConfirm && !confirm) {
      return { status: 'blocked', summary, problems: plan.stopped.map((person) => `Sẽ ngừng hoạt động: ${person}`) };
    }
    await plan.write(tx);
    return { status: 'done', summary, problems: problemsIn(plan.lines) };
  }

  private async record(tx: Tx, { kind, source, name, version }: Origin, { status, summary, problems }: Outcome, by: string | null): Promise<string> {
    const [row] = await tx.query<{ id: string }>(sql`
      INSERT INTO sis.run (kind, source, name, version, status, summary, problems, created_by)
      VALUES (${kind}, ${source}, ${name}, ${version}, ${status}, ${JSON.stringify(summary)}, ${problems}::text[], ${by}) RETURNING id`);
    await audit(tx, by, `sis.${kind}.${status}`, row!.id, { source, name, summary });
    return row!.id;
  }

  /** Mỗi trường một lần đồng bộ tại một thời điểm. */
  private async lock(tx: Tx): Promise<boolean> {
    const [row] = await tx.query<{ ok: boolean }>(sql`
      SELECT pg_try_advisory_xact_lock(hashtextextended('sis.run ' || tenancy.current_tenant(), 0)) AS ok`);
    return row!.ok;
  }
}

function courseOutcome({ importId, summary, plan }: Applied): Outcome {
  if (importId) return { status: 'done', summary, problems: problemsIn(plan.lines) };
  const guarded = (plan.sections ?? []).filter((section) => section.guarded).slice(0, SHOWN_PROBLEMS);
  return { status: 'blocked', summary, problems: guarded.map(({ code, before, remove }) => `Lớp ${code}: bỏ ${remove} trên ${before} người`) };
}

const problemsIn = (lines: readonly { line: number; errors: readonly string[] }[]) =>
  lines.filter(({ errors }) => errors.length).slice(0, SHOWN_PROBLEMS).map(({ line, errors }) => `Dòng ${line}: ${errors.join('; ')}`);

function readUpload(data: Buffer): PeopleFeed {
  try {
    return readPeople(data);
  } catch (error) {
    if (error instanceof CsvError) throw invalid({ file: error.message });
    throw error;
  }
}

const digestOf = (data: Buffer, complete: boolean) => createHash('sha256').update(complete ? 'full' : 'partial').update(data).digest('hex');
