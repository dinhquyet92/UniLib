import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { Notifier } from '../notification/public/notify.js';
import { emit, ref } from './requests.js';
import { DUE_SOON, OVERDUE } from './templates.js';

export const REMIND_DAYS = 2;
export const KEEP_DAYS = 180;
const BATCH = 500;

interface Due extends Record<string, unknown> { id: string; personId: string; dueAt: Date }

/** Việc nền: nhắc bạn đọc đang giữ sách của thư viện ngoài, và gỡ tên bạn đọc khỏi yêu cầu đã đóng lâu. */
@Injectable()
export class IllNotices {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  /** Đánh dấu hạn đã nhắc trong cùng giao dịch với việc ghi sự kiện, nên hai worker không nhắc đôi (như LoanNotices). */
  @BackgroundJob({ name: 'Nhắc hạn trả liên thư viện', everyMs: 60 * 60_000, scope: 'tenant', drain: true })
  dueSoon(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Due>(sql`
        WITH picked AS (
          SELECT r.id FROM ill.request r JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
           WHERE r.role = 'borrower' AND r.state = 'received' AND r.closed_at IS NULL AND r.due_at > now() AND r.due_soon_for IS DISTINCT FROM r.due_at
             AND (r.due_at AT TIME ZONE l.timezone)::date - (now() AT TIME ZONE l.timezone)::date <= ${REMIND_DAYS}::int
           ORDER BY r.due_at LIMIT ${BATCH} FOR UPDATE OF r SKIP LOCKED)
        UPDATE ill.request r SET due_soon_for = r.due_at FROM picked WHERE r.id = picked.id
        RETURNING r.id, r.person_id AS "personId", r.due_at AS "dueAt"`);
      for (const { id, personId, dueAt } of rows) {
        await emit(tx, 'vn.edu.unilib.ill.due_soon.v1', ref(id), { requestId: id, personId });
        await this.tell(id, personId, DUE_SOON, dueAt);
      }
      return rows.length;
    });
  }

  @BackgroundJob({ name: 'Báo liên thư viện quá hạn', everyMs: 60 * 60_000, scope: 'tenant', drain: true })
  overdue(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Due>(sql`
        WITH picked AS (
          SELECT id FROM ill.request
           WHERE role = 'borrower' AND state = 'received' AND closed_at IS NULL AND due_at < now() AND overdue_for IS DISTINCT FROM due_at
           ORDER BY due_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        UPDATE ill.request r SET overdue_for = r.due_at FROM picked WHERE r.id = picked.id
        RETURNING r.id, r.person_id AS "personId", r.due_at AS "dueAt"`);
      for (const { id, personId, dueAt } of rows) {
        await emit(tx, 'vn.edu.unilib.ill.overdue.v1', ref(id), { requestId: id, personId });
        await this.tell(id, personId, OVERDUE, dueAt);
      }
      return rows.length;
    });
  }

  /** Lời ghi và lý do là chữ tự do, có thể nêu tên người, nên xoá cùng lúc. Nhan đề giữ lại cho thống kê. */
  @BackgroundJob({ name: 'Ẩn danh yêu cầu liên thư viện cũ', everyMs: 24 * 60 * 60_000, scope: 'tenant', drain: true })
  async anonymize(): Promise<number> {
    const rows = await this.db.transaction((tx) => tx.query(sql`
      UPDATE ill.request SET person_id = NULL, note = NULL, reason = NULL, fee_note = NULL, anonymized_at = now()
       WHERE id IN (SELECT id FROM ill.request WHERE role = 'borrower' AND anonymized_at IS NULL AND closed_at < now() - make_interval(days => ${KEEP_DAYS}::int)
                     ORDER BY closed_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED) RETURNING 1 AS done`));
    return rows.length;
  }

  /** Thư mới thay thư cũ chưa gửi: đã quá hạn thì không nhắc "sắp đến hạn" nữa. */
  private async tell(id: string, personId: string, template: string, dueAt: Date): Promise<void> {
    await this.notifier.cancel(ref(id));
    await this.notifier.send({ personId, template, data: { dueAt: dueAt.toISOString() }, ref: ref(id) });
  }
}
