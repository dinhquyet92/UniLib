import { createHmac } from 'node:crypto';
import { Redis } from 'iovalkey';

export interface Verdict {
  readonly allowed: boolean;
  /** Giây phải chờ, làm tròn lên; 0 khi được. */
  readonly retryAfter: number;
  readonly remaining: number;
}

export interface Bucket {
  /** Đã băm: không để IP hay mã người vào khoá. */
  readonly key: string;
  readonly perSecond: number;
  readonly burst: number;
}

export interface Limiter {
  take(bucket: Bucket): Promise<Verdict>;
  /** Cộng một vào bộ đếm vượt hạn mức của trường, theo giờ. */
  count(tenantId: string, kind: string): Promise<void>;
  /** Số lượt vượt theo loại trong 24 giờ qua. */
  exceeded(tenantId: string): Promise<Record<string, number>>;
  readonly healthy: boolean;
  close(): Promise<void>;
}

/** Thùng token trong RAM: dùng một mình khi chưa có Valkey, và làm chỗ dựa khi Valkey hỏng. */
export class MemoryLimiter implements Limiter {
  readonly healthy = true;
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly hours = new Map<string, Record<string, number>>();

  constructor(private readonly maxBuckets = 50_000, private readonly now: () => number = Date.now) {}

  take({ key, perSecond, burst }: Bucket): Promise<Verdict> {
    const now = this.now();
    const old = this.buckets.get(key);
    let tokens = old ? Math.min(burst, old.tokens + ((now - old.at) / 1000) * perSecond) : burst;
    let verdict: Verdict;
    if (tokens >= 1) {
      tokens -= 1;
      verdict = { allowed: true, retryAfter: 0, remaining: Math.floor(tokens) };
    } else {
      verdict = { allowed: false, retryAfter: Math.max(1, Math.ceil((1 - tokens) / perSecond)), remaining: 0 };
    }
    this.buckets.delete(key);
    this.buckets.set(key, { tokens, at: now });
    // Khoá do bên ngoài gửi vào (IP), nên số thùng phải có trần; bỏ thùng cũ nhất.
    if (this.buckets.size > this.maxBuckets) this.buckets.delete(this.buckets.keys().next().value as string);
    return Promise.resolve(verdict);
  }

  count(tenantId: string, kind: string): Promise<void> {
    const hour = `${tenantId}:${Math.floor(this.now() / 3_600_000)}`;
    const row = this.hours.get(hour) ?? {};
    row[kind] = (row[kind] ?? 0) + 1;
    this.hours.set(hour, row);
    if (this.hours.size > 5_000) this.hours.delete(this.hours.keys().next().value as string);
    return Promise.resolve();
  }

  exceeded(tenantId: string): Promise<Record<string, number>> {
    const total: Record<string, number> = {};
    const current = Math.floor(this.now() / 3_600_000);
    for (let h = current - 23; h <= current; h++) {
      for (const [kind, n] of Object.entries(this.hours.get(`${tenantId}:${h}`) ?? {})) total[kind] = (total[kind] ?? 0) + n;
    }
    return Promise.resolve(total);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

// Một lệnh nguyên tử, giờ lấy từ máy chủ Valkey để nhiều instance không lệch đồng hồ.
const TAKE = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local rate, burst = tonumber(ARGV[1]), tonumber(ARGV[2])
local d = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens, at = tonumber(d[1]), tonumber(d[2])
if not tokens then tokens = burst; at = now end
tokens = math.min(burst, tokens + (now - at) / 1000 * rate)
local allowed, retry = 0, 0
if tokens >= 1 then tokens = tokens - 1; allowed = 1 else retry = math.ceil((1 - tokens) / rate) end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(burst / rate * 1000) + 1000)
return { allowed, math.floor(tokens), retry }`;

const TIMEOUT_MS = 100;
const FAILURES_TO_OPEN = 3;
const OPEN_MS = 10_000;

/**
 * Valkey là nguồn đếm chung của mọi instance. Hỏng hay chậm quá 100 ms thì cho qua bằng bộ đếm riêng của instance này với
 * cùng hạn mức, và ngắt mạch 10 giây: thư viện không được ngừng vì mất bộ đếm (docs/dac-ta/api-cong-khai.md, mục 3.4).
 */
export class ValkeyLimiter implements Limiter {
  private readonly client: Redis;
  private failures = 0;
  private openUntil = 0;
  private warnedAt = 0;

  constructor(url: string, private readonly fallback: Limiter = new MemoryLimiter(), private readonly now: () => number = Date.now) {
    this.client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false, connectTimeout: 1_000, commandTimeout: TIMEOUT_MS });
    this.client.on('error', () => undefined); // lỗi được xử lý ở từng lệnh
    this.client.defineCommand('rlTake', { numberOfKeys: 1, lua: TAKE });
  }

  get healthy(): boolean {
    return this.now() >= this.openUntil;
  }

  async take(bucket: Bucket): Promise<Verdict> {
    if (!this.healthy) return this.fallback.take(bucket);
    try {
      const [allowed, remaining, retry] = (await this.run(() => (this.client as unknown as { rlTake: (...args: unknown[]) => Promise<number[]> }).rlTake(bucket.key, bucket.perSecond, bucket.burst))) as [number, number, number];
      return { allowed: allowed === 1, remaining, retryAfter: retry };
    } catch {
      return this.fallback.take(bucket);
    }
  }

  async count(tenantId: string, kind: string): Promise<void> {
    await this.fallback.count(tenantId, kind);
    if (!this.healthy) return;
    const hour = new Date(this.now()).toISOString().slice(0, 13).replace(/\D/g, '');
    const key = `rlx:{${tenantId}}:${hour}`;
    await this.run(() => this.client.multi().hincrby(key, kind, 1).expire(key, 26 * 3600).exec()).catch(() => undefined);
  }

  async exceeded(tenantId: string): Promise<Record<string, number>> {
    if (!this.healthy) return this.fallback.exceeded(tenantId);
    const total: Record<string, number> = {};
    try {
      for (let h = 0; h < 24; h++) {
        const hour = new Date(this.now() - h * 3_600_000).toISOString().slice(0, 13).replace(/\D/g, '');
        const row = await this.run(() => this.client.hgetall(`rlx:{${tenantId}}:${hour}`));
        for (const [kind, n] of Object.entries(row)) total[kind] = (total[kind] ?? 0) + Number(n);
      }
      return total;
    } catch {
      return this.fallback.exceeded(tenantId);
    }
  }

  private async run<T>(command: () => Promise<T>): Promise<T> {
    try {
      if (this.client.status === 'wait') await this.client.connect();
      const result = await Promise.race([command(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Valkey quá 100 ms')), TIMEOUT_MS).unref())]);
      this.failures = 0;
      return result;
    } catch (error) {
      if (++this.failures >= FAILURES_TO_OPEN) {
        this.openUntil = this.now() + OPEN_MS;
        this.failures = 0;
        if (this.now() - this.warnedAt > 60_000) {
          this.warnedAt = this.now();
          console.warn('Bộ đếm giới hạn tốc độ: Valkey không dùng được, đếm riêng từng instance trong 10 giây.', (error as Error).message);
        }
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.client.disconnect();
  }
}

/** Băm có khoá để IP và mã người không nằm nguyên văn trong Valkey. */
export const subjectKey = (salt: string, tenantId: string, kind: string, subject: string): string =>
  `rl:{${tenantId}}:${kind}:${createHmac('sha256', salt).update(`${tenantId}\0${subject}`).digest('base64url').slice(0, 22)}`;
