import { Inject, Injectable } from '@nestjs/common';
import type { DomainEvent, EventOf } from '@unilib/contracts/event';
import type { CirculationEvents } from '@unilib/contracts/events/circulation';
import type { RepositoryEvents } from '@unilib/contracts/events/repository';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { EventConsumer } from '../events/public/consumer.js';
import { Notifier } from './public/notify.js';
import { TOLD_STATES } from './templates.js';

/** Người trong sự kiện: có personId thì dùng, không thì tra theo mã sinh viên, cán bộ. */
interface Who {
  readonly personId?: string;
  readonly personCode?: string | null;
}

/**
 * Sự kiện nghiệp vụ thành thông báo (docs/dac-ta/notification.md, mục 1). Sự kiện mới về cùng một đối tượng thay thông
 * báo cũ chưa gửi: đã quá hạn thì không nhắc "sắp đến hạn" nữa, đã trả thì không nhắc gì.
 */
@Injectable()
export class NoticeConsumers {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  @EventConsumer({ name: 'notification.loan', types: ['vn.edu.unilib.loan.due_soon.v1', 'vn.edu.unilib.loan.overdue.v1'] })
  async loan({ type, subject, data }: DomainEvent<string, Who & { readonly dueAt: string }>): Promise<void> {
    const overdue = type === 'vn.edu.unilib.loan.overdue.v1';
    if (!overdue && Date.parse(data.dueAt) <= Date.now()) return; // sự kiện tới muộn, sẽ có thư quá hạn
    await this.replace(subject, data, overdue ? 'loan_overdue' : 'loan_due_soon', { dueAt: data.dueAt });
  }

  @EventConsumer({ name: 'notification.hold', types: ['vn.edu.unilib.hold.ready.v1'] })
  async hold({ subject, data }: EventOf<CirculationEvents, 'vn.edu.unilib.hold.ready.v1'>): Promise<void> {
    if (Date.parse(data.pickupUntil) <= Date.now()) return;
    await this.replace(subject, data, 'hold_ready', { pickupUntil: data.pickupUntil });
  }

  @EventConsumer({
    name: 'notification.over',
    types: ['vn.edu.unilib.loan.returned.v1', 'vn.edu.unilib.loan.renewed.v1', 'vn.edu.unilib.hold.expired.v1'],
  })
  async over({ subject }: DomainEvent): Promise<void> {
    await this.notifier.cancel(subject);
  }

  @EventConsumer({ name: 'notification.submission', types: ['vn.edu.unilib.submission.state_changed.v1'] })
  async submission({ subject, data }: EventOf<RepositoryEvents, 'vn.edu.unilib.submission.state_changed.v1'>): Promise<void> {
    const { submissionId, state, personCode, advisorCode } = data;
    if (state === 'advisor_review') await this.replace(subject, { personCode: advisorCode }, 'submission_review', { submissionId });
    else if (TOLD_STATES.includes(state)) await this.replace(subject, { personCode }, 'submission_state', { submissionId, state });
  }

  private async replace(ref: string, who: Who, template: string, data: Record<string, string>): Promise<void> {
    await this.notifier.cancel(ref);
    const [person] = await this.db.transaction((tx) =>
      tx.query<{ id: string }>(sql`
        SELECT id FROM iam.person
         WHERE CASE WHEN ${who.personId ?? null}::uuid IS NOT NULL THEN id = ${who.personId ?? null}::uuid
                    ELSE external_id = ${who.personCode ?? null} END`));
    if (person) await this.notifier.send({ personId: person.id, template, data, ref });
  }
}
