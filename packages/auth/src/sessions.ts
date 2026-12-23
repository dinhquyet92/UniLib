import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { ValkeyStore } from './valkey-store.js';

const IDLE_SECONDS = 2 * 3600; // không dùng 2 giờ thì hết phiên
const ABSOLUTE_SECONDS = 12 * 3600; // dùng liên tục cũng phải đăng nhập lại
const REFRESH_AHEAD_MS = 30_000;
const LOCK_SECONDS = 15;

export interface Tokens {
  readonly accessToken: string;
  readonly accessExpiresAt: number;
  readonly refreshToken: string | null;
  readonly idToken: string;
}

export interface ActiveSession extends Tokens {
  readonly sub: string;
  readonly sid: string | null;
  readonly createdAt: number;
}

/** 'rejected': máy chủ định danh từ chối (khoá tài khoản, đã đăng xuất). Lỗi khác thì ném. */
export type Refresh = (refreshToken: string) => Promise<Omit<Tokens, 'idToken'> & { idToken?: string } | 'rejected'>;

/**
 * Phiên đăng nhập của một ứng dụng Next.js, lưu ở Valkey. Trình duyệt chỉ giữ một mã
 * ngẫu nhiên. Valkey chỉ giữ băm của mã đó và nội dung mã hoá bằng chính mã đó, nên ai
 * đọc trộm được Valkey cũng không lấy được phiên hay token nào.
 */
export class SessionStore {
  constructor(
    private readonly store: ValkeyStore,
    private readonly app: 'web' | 'admin',
  ) {}

  async create(tenant: string, session: ActiveSession): Promise<string> {
    const id = randomBytes(32).toString('base64url');
    const key = this.key(tenant, id);
    // Ghi chỉ mục trước: lỡ dừng giữa chừng thì thừa một mục, chứ không có phiên nào
    // mà lệnh đăng xuất từ xa không tìm ra.
    await this.store.addMember(this.index(tenant, 'sub', session.sub), key, ABSOLUTE_SECONDS);
    if (session.sid) await this.store.addMember(this.index(tenant, 'sid', session.sid), key, ABSOLUTE_SECONDS);
    await this.store.set(key, seal(id, session), IDLE_SECONDS);
    return id;
  }

  /** Phiên còn hiệu lực, token đã được làm mới nếu sắp hết hạn. */
  async read(tenant: string, id: string, refresh: Refresh): Promise<ActiveSession | null> {
    const key = this.key(tenant, id);
    const session = await this.load(key, id);
    if (!session) return null;
    const ttl = remaining(session);
    if (ttl <= 0) {
      await this.store.delete(key);
      return null;
    }
    if (session.accessExpiresAt - Date.now() > REFRESH_AHEAD_MS) {
      await this.store.expire(key, ttl);
      return session;
    }
    return this.refreshOnce(key, id, session, refresh);
  }

  async destroy(tenant: string, id: string): Promise<ActiveSession | null> {
    const raw = await this.store.take(this.key(tenant, id));
    return raw ? open(id, raw) : null;
  }

  /** Đăng xuất từ xa: theo phiên của máy chủ định danh, hoặc mọi phiên của một người. */
  async destroyBy(tenant: string, kind: 'sid' | 'sub', value: string): Promise<number> {
    const index = this.index(tenant, kind, value);
    const keys = await this.store.members(index);
    await this.store.delete(...keys, index);
    return keys.length;
  }

  /**
   * Refresh token chỉ dùng được một lần, nên nhiều yêu cầu cùng lúc phải nhường nhau:
   * một bên làm mới, các bên còn lại chờ kết quả.
   */
  private async refreshOnce(
    key: string,
    id: string,
    session: ActiveSession,
    refresh: Refresh,
  ): Promise<ActiveSession | null> {
    const lock = `${key}:lock`;
    const deadline = Date.now() + LOCK_SECONDS * 1000;
    while (!(await this.store.setIfAbsent(lock, '1', LOCK_SECONDS))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const latest = await this.load(key, id);
      if (!latest) return null;
      if (latest.accessToken !== session.accessToken) return latest;
      if (Date.now() > deadline) throw new Error('Chờ làm mới token quá lâu');
    }
    try {
      const latest = await this.load(key, id);
      if (!latest) return null;
      if (latest.accessToken !== session.accessToken) return latest;

      const stillValid = latest.accessExpiresAt > Date.now();
      if (!latest.refreshToken) {
        if (stillValid) return latest;
        await this.store.delete(key);
        return null;
      }
      let result: Awaited<ReturnType<Refresh>>;
      try {
        result = await refresh(latest.refreshToken);
      } catch (error) {
        if (stillValid) return latest; // máy chủ định danh chập chờn, token cũ vẫn dùng được
        throw error;
      }
      if (result === 'rejected') {
        await this.store.delete(key);
        return null;
      }
      const renewed: ActiveSession = { ...latest, ...result, idToken: result.idToken ?? latest.idToken };
      // Chỉ ghi đè, không tạo lại: nếu trong lúc chờ đã có lệnh đăng xuất thì phiên phải mất hẳn.
      const saved = await this.store.setIfPresent(key, seal(id, renewed), remaining(renewed));
      return saved ? renewed : null;
    } finally {
      await this.store.delete(lock);
    }
  }

  private async load(key: string, id: string): Promise<ActiveSession | null> {
    const raw = await this.store.get(key);
    return raw ? open(id, raw) : null;
  }

  private key(tenant: string, id: string): string {
    return `t:${tenant}:${this.app}:session:${hash('key', id).toString('base64url')}`;
  }

  private index(tenant: string, kind: 'sid' | 'sub', value: string): string {
    return `t:${tenant}:${this.app}:by-${kind}:${hash(kind, value).toString('base64url')}`;
  }
}

function remaining({ createdAt }: ActiveSession): number {
  return Math.min(IDLE_SECONDS, Math.floor((createdAt - Date.now()) / 1000) + ABSOLUTE_SECONDS);
}

function hash(purpose: string, value: string): Buffer {
  return createHash('sha256').update(`unilib:${purpose}:${value}`).digest();
}

function seal(id: string, session: ActiveSession): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', hash('seal', id), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open(id: string, sealed: string): ActiveSession {
  const data = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', hash('seal', id), data.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
}
