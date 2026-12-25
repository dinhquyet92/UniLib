import type { DomainEvent } from '@unilib/contracts/event';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { Consumer } from './public/consumer.js';

const BATCH = 20;
/** Nghỉ 30 giây, 1, 2, 4... phút, tối đa 1 giờ giữa hai lần thử: 30 lần là khoảng 23 giờ. */
const MAX_ATTEMPTS = 30;

type Claimed = Omit<DomainEvent, 'time'> & { readonly time: Date; readonly attempts: number };

/**
 * Đọc platform.outbox và giao từng sự kiện cho các consumer (docs/dac-ta/events.md). Giao ít nhất một lần; platform.inbox
 * ghi cùng giao dịch xử lý nên mỗi consumer chỉ xử lý một lần, dù có nhiều worker hay worker chết giữa chừng.
 */
export class Relay {
  private readonly consumers = new Map<string, Consumer>();

  constructor(private readonly db: Database) {}

  /** Chỉ EventsModule gọi, lúc khởi động. */
  register(consumer: Consumer): void {
    if (this.consumers.has(consumer.name)) throw new Error(`Hai consumer cùng tên "${consumer.name}"`);
    this.consumers.set(consumer.name, consumer);
  }

  @BackgroundJob({ name: 'Giao sự kiện', everyMs: 1_000, scope: 'tenant', drain: true })
  async run(signal: AbortSignal): Promise<number> {
    const events = await this.claim();
    for (const [i, event] of events.entries()) {
      if (signal.aborted) {
        await this.release(events.slice(i).map(({ id }) => id));
        break;
      }
      await this.deliver(event);
    }
    return events.length;
  }

  /** Sự kiện chứa mã người mượn nên chỉ giữ 30 ngày, đủ để tra lỗi và phát lại (docs/03, mục 3.4). */
  @BackgroundJob({ name: 'Xoá sự kiện cũ', everyMs: 3_600_000, scope: 'tenant', drain: true })
  purge(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ n: number }>(sql`
        WITH old AS (
          DELETE FROM platform.outbox WHERE id IN (
            SELECT id FROM platform.outbox WHERE coalesce(published_at, failed_at) < now() - interval '30 days' LIMIT 1000)
          RETURNING id),
        seen AS (DELETE FROM platform.inbox WHERE event_id IN (SELECT id FROM old))
        SELECT count(*)::int AS n FROM old`);
      return row!.n;
    });
  }

  /**
   * Nhận một lô trong 5 phút: worker khác bỏ qua các dòng này, còn worker chết thì hết 5 phút chúng được giao lại.
   * Không giữ khoá dòng trong lúc consumer chạy.
   */
  private async claim(): Promise<Claimed[]> {
    const events = await this.db.transaction((tx) =>
      tx.query<Claimed>(sql`
        UPDATE platform.outbox o SET attempts = o.attempts + 1, next_attempt_at = now() + interval '5 minutes'
          FROM (SELECT id FROM platform.outbox
                 WHERE published_at IS NULL AND failed_at IS NULL AND next_attempt_at <= now()
                 ORDER BY next_attempt_at, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED) due
         WHERE o.id = due.id
        RETURNING o.id, o.type, o.subject, o.occurred_at AS time, o.data, o.attempts`));
    return events.sort((a, b) => (a.id < b.id ? -1 : 1)); // uuidv7: gần đúng thứ tự xảy ra
  }

  private async release(ids: string[]): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE platform.outbox SET attempts = attempts - 1, next_attempt_at = now()
         WHERE id = ANY (${ids}::uuid[]) AND published_at IS NULL AND failed_at IS NULL`));
  }

  private async deliver({ attempts, time, ...rest }: Claimed): Promise<void> {
    const event: DomainEvent = { ...rest, time: time.toISOString() };
    const errors: string[] = [];
    if (attempts > MAX_ATTEMPTS) errors.push('worker dừng đột ngột khi đang xử lý');
    else {
      for (const consumer of this.consumers.values()) {
        if (!consumer.accepts(event.type)) continue;
        // Consumer này lỗi không chặn consumer khác; lần sau chỉ consumer lỗi phải chạy lại.
        await this.handOver(consumer, event).catch((error: Error) => errors.push(`${consumer.name}: ${error.message}`));
      }
    }
    if (errors.length === 0) {
      await this.db.transaction((tx) =>
        tx.query(sql`UPDATE platform.outbox SET published_at = now(), failed_at = NULL, last_error = NULL WHERE id = ${event.id} AND published_at IS NULL`));
      return;
    }
    const message = errors.join('; ').slice(0, 1000);
    const givenUp = attempts >= MAX_ATTEMPTS;
    console.error(`Sự kiện ${event.type} ${event.id} lỗi lần ${attempts}${givenUp ? ', không thử nữa' : ''}: ${message}`);
    // attempts còn nguyên thì mới là lượt của mình: quá 5 phút, worker khác có thể đã nhận lại.
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE platform.outbox
           SET last_error = ${message}, failed_at = CASE WHEN ${givenUp}::boolean THEN now() END,
               next_attempt_at = now() + least(interval '30 seconds' * power(2, least(attempts, 10) - 1), interval '1 hour')
         WHERE id = ${event.id} AND attempts = ${attempts} AND published_at IS NULL`));
  }

  private handOver(consumer: Consumer, event: DomainEvent): Promise<void> {
    return this.db.transaction(async (tx) => {
      // Worker khác đang xử lý đúng sự kiện này thì lệnh chờ nó xong: nó thành công thì bỏ qua, nó lỗi thì tới lượt mình.
      const [first] = await tx.query(sql`
        INSERT INTO platform.inbox (event_id, consumer) VALUES (${event.id}, ${consumer.name}) ON CONFLICT DO NOTHING RETURNING 1 AS ok`);
      if (!first) return;
      await consumer.handle(event);
      // Consumer nuốt một lỗi SQL thì giao dịch đã hỏng, mà COMMIT lúc đó huỷ hết nhưng không báo lỗi. Lệnh này báo.
      await tx.query(sql`SELECT 1 AS ok`);
    });
  }
}
