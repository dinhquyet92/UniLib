import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes } from 'node:crypto';
import { type BeforeApplicationShutdown, Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Database, type Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { requestAgent, requestIp } from '../../../http/request-context.js';
import { type Tenant, TenantContext } from '../../../tenancy/tenant-context.js';
import { isRobot } from '../robots.js';

const CAPACITY = 5_000;
const FLUSH_MS = 5_000;

export interface Usage {
  /** investigation: xem trang biểu ghi. request: mở đọc hoặc tải nội dung; tự tính luôn là một investigation. */
  readonly kind: 'investigation' | 'request';
  readonly instanceId: string;
  readonly objectId?: string;
  /** Người đã đăng nhập. Không có thì phân biệt bằng IP và user-agent của yêu cầu đang xử lý. */
  readonly personId?: string | null;
}

interface Pending extends Usage {
  readonly tenant: Tenant;
  readonly at: Date;
  readonly ip: string | null;
  readonly agent: string | null;
}

const dayOf = new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Ho_Chi_Minh' });

/**
 * Ghi lượt dùng mà không làm chậm đường đọc (docs/dac-ta/bao-quan-thong-ke.md, mục 3.3): record() chỉ đẩy vào RAM, cứ 5 giây ghi
 * một lần trong giao dịch riêng. IP, user-agent, mã người chỉ nằm trong RAM tới lần ghi kế; CSDL chỉ nhận băm theo khoá của ngày.
 * Tiến trình chết đột ngột thì mất tối đa vài giây lượt dùng.
 */
@Injectable()
export class UsageSink implements OnModuleInit, BeforeApplicationShutdown {
  private pending: Pending[] = [];
  private readonly dropped = new Map<string, { tenant: Tenant; count: number }>();
  private readonly keys = new Map<string, Buffer>();
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  /** Ngữ cảnh lúc khởi động, không có trường hay giao dịch nào: gọi flush() từ trong một yêu cầu cũng không ghi chung giao dịch của nó. */
  private readonly outside = AsyncLocalStorage.snapshot();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  /** Đồng bộ, không chạm CSDL, không bao giờ ném: đếm hỏng không được làm hỏng việc đọc. */
  record(usage: Usage): void {
    try {
      const tenant = this.tenants.require();
      if (this.pending.length >= CAPACITY) return this.drop(tenant, 1);
      this.pending.push({ ...usage, tenant, at: new Date(), ip: requestIp(), agent: requestAgent() });
    } catch (error) {
      console.error('Không ghi được lượt dùng:', (error as Error).message);
    }
  }

  /** Lần lượt, không chồng nhau. */
  flush(): Promise<void> {
    return (this.flushing = this.outside(() => this.flushing.then(() => this.write())));
  }

  private async write(): Promise<void> {
    if (!this.pending.length && !this.dropped.size) return;
    const batches = new Map<string, { tenant: Tenant; rows: Pending[]; dropped: number }>();
    const batch = (tenant: Tenant) => {
      const found = batches.get(tenant.id) ?? { tenant, rows: [], dropped: 0 };
      batches.set(tenant.id, found);
      return found;
    };
    for (const row of this.pending) batch(row.tenant).rows.push(row);
    for (const { tenant, count } of this.dropped.values()) batch(tenant).dropped = count;
    this.pending = [];
    this.dropped.clear();
    for (const { tenant, rows, dropped } of batches.values()) {
      try {
        await this.tenants.run(tenant, () => this.db.transaction((tx) => this.save(tx, tenant, rows, dropped)));
      } catch (error) {
        // CSDL đang nghẽn: giữ lại cho lần sau trong phạm vi bộ đệm, quá thì bỏ và đếm.
        console.error(`Chưa ghi được ${rows.length} lượt dùng của ${tenant.slug}:`, (error as Error).message);
        const kept = rows.slice(0, Math.max(0, CAPACITY - this.pending.length));
        this.pending = [...kept, ...this.pending];
        this.drop(tenant, dropped + rows.length - kept.length);
      }
    }
  }

  private drop(tenant: Tenant, count: number): void {
    if (count > 0) this.dropped.set(tenant.id, { tenant, count: (this.dropped.get(tenant.id)?.count ?? 0) + count });
  }

  private async save(tx: Tx, tenant: Tenant, rows: readonly Pending[], dropped: number): Promise<void> {
    if (dropped) {
      await tx.query(sql`
        INSERT INTO analytics.usage_excluded_daily AS d (day, dropped) VALUES (${dayOf.format(new Date())}::date, ${dropped})
        ON CONFLICT (tenant_id, day) DO UPDATE SET dropped = d.dropped + EXCLUDED.dropped`);
    }
    if (!rows.length) return;
    const hashes: Buffer[] = [];
    for (const row of rows) {
      const key = await this.key(tx, tenant, dayOf.format(row.at));
      const subject = row.personId ? `person|${row.personId}` : `guest|${row.ip ?? ''}|${row.agent ?? ''}`;
      hashes.push(createHmac('sha256', key).update(`${tenant.id}|${subject}`).digest().subarray(0, 16));
    }
    await tx.query(sql`
      INSERT INTO analytics.usage_event (at, instance_id, digital_object_id, kind, subject_hash, bot)
      SELECT * FROM unnest(${rows.map((r) => r.at)}::timestamptz[], ${rows.map((r) => r.instanceId)}::uuid[], ${rows.map((r) => r.objectId ?? null)}::uuid[],
                           ${rows.map((r) => r.kind)}::text[], ${hashes}::bytea[], ${rows.map((r) => isRobot(r.agent))}::boolean[])`);
  }

  /** Khoá ngẫu nhiên của ngày, chung cho mọi instance qua CSDL. Hai instance cùng tạo thì cả hai dùng khoá ghi trước. */
  private async key(tx: Tx, tenant: Tenant, day: string): Promise<Buffer> {
    const name = `${tenant.id} ${day}`;
    const cached = this.keys.get(name);
    if (cached) return cached;
    const read = () => tx.query<{ key: Buffer }>(sql`SELECT key FROM analytics.usage_key WHERE day = ${day}::date`);
    let [found] = await read();
    if (found) {
      // Chỉ nhớ khoá đã có sẵn: khoá vừa tạo còn có thể bị hoàn tác cùng giao dịch này.
      if (this.keys.size >= 1_000) this.keys.clear();
      this.keys.set(name, found.key);
    } else {
      await tx.query(sql`INSERT INTO analytics.usage_key (day, key) VALUES (${day}::date, ${randomBytes(32)}) ON CONFLICT DO NOTHING`);
      [found] = await read();
    }
    if (!found) throw new Error('Không tạo được khoá băm của ngày');
    return found.key;
  }
}

/** Đứng riêng, không import AnalyticsModule: module đó gọi vào access, còn access và catalog gọi vào đây (vòng import). */
@Module({ providers: [UsageSink], exports: [UsageSink] })
export class UsageModule {}
