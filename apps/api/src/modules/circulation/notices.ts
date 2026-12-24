import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { KEEP_DAYS, PREFIX } from './idempotency.js';
import { outbox } from './outbox.js';

interface Due extends Record<string, unknown> { id: string; personId: string; personCode: string | null; dueAt: Date; days: number }
const BATCH = 500;

/** Việc nền: nhắc sắp đến hạn, quá hạn, và dọn khoá idempotency cũ. */
@Injectable()
export class LoanNotices {
  constructor(@Inject(Database) private readonly db: Database) {}

  /**
   * Số ngày tính theo ngày lịch ở múi giờ cơ sở. Đánh dấu hạn đã nhắc trong cùng giao dịch với việc ghi sự kiện, nên hai
   * worker không nhắc đôi.
   */
  @BackgroundJob({ name: 'Nhắc sách sắp đến hạn', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  dueSoon(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Due>(sql`
        WITH picked AS (
          SELECT o.id, (o.due_at AT TIME ZONE l.timezone)::date - (now() AT TIME ZONE l.timezone)::date AS days
            FROM circulation.loan o JOIN iam.library l ON (l.tenant_id, l.id) = (o.tenant_id, o.library_id)
           WHERE o.returned_at IS NULL AND o.due_at > now() AND o.due_at < now() + interval '32 days'
             AND o.due_soon_for IS DISTINCT FROM o.due_at
             AND coalesce((o.rule_snapshot->>'remindDays')::int, 2) > 0
             AND (o.due_at AT TIME ZONE l.timezone)::date - (now() AT TIME ZONE l.timezone)::date
                 <= coalesce((o.rule_snapshot->>'remindDays')::int, 2)
           ORDER BY o.due_at LIMIT ${BATCH} FOR UPDATE OF o SKIP LOCKED)
        UPDATE circulation.loan o SET due_soon_for = o.due_at
          FROM picked, iam.person p
         WHERE o.id = picked.id AND (p.tenant_id, p.id) = (o.tenant_id, o.person_id)
        RETURNING o.id, o.person_id AS "personId", p.external_id AS "personCode", o.due_at AS "dueAt", picked.days`);
      for (const { id, personId, personCode, dueAt, days } of rows) {
        await outbox(tx, 'loan.due_soon', `loans/${id}`, { personId, personCode, loanId: id, dueAt: dueAt.toISOString(), daysLeft: days });
      }
      return rows.length;
    });
  }

  @BackgroundJob({ name: 'Báo sách quá hạn', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  overdue(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Due>(sql`
        WITH picked AS (
          SELECT o.id, (now() AT TIME ZONE l.timezone)::date - (o.due_at AT TIME ZONE l.timezone)::date AS days
            FROM circulation.loan o JOIN iam.library l ON (l.tenant_id, l.id) = (o.tenant_id, o.library_id)
           WHERE o.returned_at IS NULL AND o.due_at < now() AND o.overdue_for IS DISTINCT FROM o.due_at
           ORDER BY o.due_at LIMIT ${BATCH} FOR UPDATE OF o SKIP LOCKED)
        UPDATE circulation.loan o SET overdue_for = o.due_at
          FROM picked, iam.person p
         WHERE o.id = picked.id AND (p.tenant_id, p.id) = (o.tenant_id, o.person_id)
        RETURNING o.id, o.person_id AS "personId", p.external_id AS "personCode", o.due_at AS "dueAt", picked.days`);
      for (const { id, personId, personCode, dueAt, days } of rows) {
        await outbox(tx, 'loan.overdue', `loans/${id}`, { personId, personCode, loanId: id, dueAt: dueAt.toISOString(), daysOverdue: days });
      }
      return rows.length;
    });
  }

  @BackgroundJob({ name: 'Dọn khoá idempotency của mượn trả', everyMs: 60 * 60_000, scope: 'tenant' })
  forgetKeys(): Promise<number> {
    return this.db.transaction(async (tx) => (await tx.query(sql`
      DELETE FROM platform.idempotency_key
       WHERE client_id LIKE ${`${PREFIX}%`} AND created_at < now() - make_interval(days => ${KEEP_DAYS}::int) RETURNING 1`)).length);
  }
}
