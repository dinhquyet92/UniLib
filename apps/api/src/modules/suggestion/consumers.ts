import { Inject, Injectable } from '@nestjs/common';
import type { EventOf } from '@unilib/contracts/event';
import type { AcquisitionEvents } from '@unilib/contracts/events/acquisition';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { requestStatus } from '../acquisition/public/requests.js';
import { EventConsumer } from '../events/public/consumer.js';
import { Notifier } from '../notification/public/notify.js';
import { ARRIVED } from './templates.js';

/** Sách mua theo đề nghị của bạn đọc đã về thì báo bạn đó (docs/dac-ta/serials-bo-sung.md, mục 3.5). */
@Injectable()
export class SuggestionConsumers {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  /** Sự kiện phát mỗi đợt nhận; chỉ báo khi đề nghị mua đã nhận đủ, để một đề nghị chỉ nhận một thư. */
  @EventConsumer({ name: 'suggestion.arrived', types: ['vn.edu.unilib.order.received.v1'] })
  async arrived({ data }: EventOf<AcquisitionEvents, 'vn.edu.unilib.order.received.v1'>): Promise<void> {
    await this.db.transaction(async (tx) => {
      if ((await requestStatus(tx, data.requestId)) !== 'received') return;
      // Đề nghị của bạn đọc chỉ người đó và người giữ vai trò acquisitions đọc được (RLS). Consumer không đăng nhập thay ai,
      // nên đọc với tư cách người đã chấp nhận (còn vai trò), không còn thì một người đang giữ vai trò. Chỉ đọc mã người và mã đề nghị.
      const [holder] = await tx.query<{ id: string }>(sql`
        SELECT g.person_id AS id FROM iam.role_grant g
         WHERE g.role = 'acquisitions' AND (g.expires_at IS NULL OR g.expires_at > now())
         ORDER BY (g.person_id = (SELECT created_by FROM acquisition.request WHERE id = ${data.requestId})) DESC, g.person_id LIMIT 1`);
      if (!holder) return;
      await tx.query(sql`SELECT set_config('app.person_id', ${holder.id}, true)`);
      const [found] = await tx.query<{ id: string; personId: string }>(sql`
        SELECT id, person_id AS "personId" FROM acquisition.person_suggestion WHERE request_id = ${data.requestId} AND status = 'accepted'`);
      await tx.query(sql`SELECT set_config('app.person_id', '', true)`);
      if (!found) return;
      const ref = `suggestions/${found.id}`;
      // Thư "đã chấp nhận" chưa gửi thì bỏ: sách đã về, báo một lần là đủ.
      await this.notifier.cancel(ref);
      await this.notifier.send({ personId: found.personId, template: ARRIVED, data: {}, ref: `${ref}/arrived` });
    });
  }
}
