import { Controller, Get, Header, Inject, Injectable, NotFoundException, Param } from '@nestjs/common';
import type { CirculationEvents } from '@unilib/contracts/events/circulation';
import type { SisEvents } from '@unilib/contracts/events/sis';
import { Access } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { type Clearance, ClearancePort } from '../circulation/public/clearance.js';
import { EventConsumer } from '../events/public/consumer.js';
import { emitter } from '../events/public/emit.js';

const emit = emitter<SisEvents>();
const BATCH = 100;

/** Phần mềm đào tạo hỏi trước khi cho tốt nghiệp (docs/dac-ta/sis.md, mục 2). */
@Controller('v1/patrons')
export class ClearanceController {
  constructor(@Inject(ClearancePort) private readonly port: ClearancePort) {}

  @Get(':code/clearance')
  @Access({ machine: 'clearance:read' })
  @Header('cache-control', 'no-store')
  async clearance(@Param('code') code: string): Promise<Clearance> {
    const found = /\p{C}/u.test(code) ? null : await this.port.balance(code);
    if (!found) throw new NotFoundException({ code: 'unknown_patron', message: 'Trường không có mã sinh viên, cán bộ này' });
    const { personCode, clear, openLoans, balance, checkedAt } = found; // cổng có thêm mục sau này thì cũng không tự lọt ra ngoài
    return { personCode, clear, openLoans, balance, checkedAt };
  }
}

/** Phát clearance.changed khi một người chuyển giữa còn nợ và không nợ (docs/dac-ta/sis.md, mục 3). */
@Injectable()
export class ClearanceWatch {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ClearancePort) private readonly port: ClearancePort,
  ) {}

  @EventConsumer({
    name: 'sis.clearance',
    types: ['vn.edu.unilib.loan.created.v1', 'vn.edu.unilib.loan.returned.v1', 'vn.edu.unilib.fee.assessed.v1', 'vn.edu.unilib.fee.settled.v1'],
  })
  onChange({ data }: { data: CirculationEvents['vn.edu.unilib.loan.returned.v1'] }): Promise<void> {
    return this.db.transaction((tx) => this.check(tx, data.personId));
  }

  /** Báo mất mà không thu phí thì hết nợ nhưng không có sự kiện nào, nên mỗi ngày xem lại người đang ghi là còn nợ. */
  @BackgroundJob({ name: 'Rà lại người còn nợ thư viện', everyMs: 10 * 60_000, scope: 'tenant', drain: true })
  recheck(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ personId: string }>(sql`
        UPDATE sis.clearance_state SET checked_at = now()
         WHERE person_id IN (SELECT person_id FROM sis.clearance_state WHERE NOT clear AND checked_at < now() - interval '1 day'
                              ORDER BY checked_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        RETURNING person_id AS "personId"`);
      for (const { personId } of rows) await this.check(tx, personId);
      return rows.length;
    });
  }

  private async check(tx: Tx, personId: string): Promise<void> {
    // Giữ dòng của người này tới hết giao dịch: hai worker xử lý hai sự kiện của họ thì lần lượt, lần sau thấy kết quả lần trước.
    const [state] = await tx.query<{ clear: boolean | null }>(sql`
      INSERT INTO sis.clearance_state (person_id)
      SELECT id FROM iam.person WHERE id = ${personId} AND external_id IS NOT NULL
      ON CONFLICT (tenant_id, person_id) DO UPDATE SET checked_at = now() RETURNING clear`);
    if (!state) return; // chưa có mã, hoặc hồ sơ không còn
    const [{ code }] = (await tx.query<{ code: string }>(sql`SELECT external_id AS code FROM iam.person WHERE id = ${personId}`)) as [{ code: string }];
    const now = await this.port.balance(code);
    if (!now || now.clear === state.clear) return;
    await tx.query(sql`UPDATE sis.clearance_state SET clear = ${now.clear} WHERE person_id = ${personId}`);
    await emit(tx, 'vn.edu.unilib.clearance.changed.v1', `patrons/${personId}`, { personId, personCode: code, clear: now.clear });
  }
}
