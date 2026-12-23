import { Redis } from 'iovalkey';

/** Vài lệnh Valkey mà phiên đăng nhập cần. */
export class ValkeyStore {
  private readonly client: Redis;

  constructor(url: string) {
    this.client = new Redis(url, { maxRetriesPerRequest: 2, connectTimeout: 3_000, commandTimeout: 3_000 });
    this.client.on('error', (error) => console.error('Valkey:', error.message));
  }

  get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  /** false: khoá đã tồn tại. */
  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, value, 'EX', ttlSeconds, 'NX')) === 'OK';
  }

  /** false: khoá không còn. */
  async setIfPresent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, value, 'EX', ttlSeconds, 'XX')) === 'OK';
  }

  async expire(key: string, ttlSeconds: number): Promise<void> {
    await this.client.expire(key, ttlSeconds);
  }

  /** Đọc và xoá trong một lệnh: chỉ một bên gọi nhận được giá trị. */
  take(key: string): Promise<string | null> {
    return this.client.getdel(key);
  }

  async delete(...keys: string[]): Promise<void> {
    if (keys.length) await this.client.del(...keys);
  }

  async addMember(key: string, member: string, ttlSeconds: number): Promise<void> {
    await this.client.multi().sadd(key, member).expire(key, ttlSeconds).exec();
  }

  members(key: string): Promise<string[]> {
    return this.client.smembers(key);
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}
