import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface PasswordHash {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const DEFAULTS = { N: 16384, r: 8, p: 1 };

const derive = (password: string, salt: Buffer, length: number, { N, r, p }: typeof DEFAULTS) =>
  new Promise<Buffer>((done, fail) =>
    scrypt(password.normalize('NFC'), salt, length, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error ? fail(error) : done(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, DEFAULTS);
  return ['scrypt', DEFAULTS.N, DEFAULTS.r, DEFAULTS.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

/** null: không đúng dạng `scrypt$N$r$p$muối$băm` hoặc tham số ngoài giới hạn. */
export function parseHash(text: string): PasswordHash | null {
  const match = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/]+=*)\$([A-Za-z0-9+/]+=*)$/.exec(text);
  if (!match) return null;
  const [N, r, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const salt = Buffer.from(match[4]!, 'base64');
  const hash = Buffer.from(match[5]!, 'base64');
  const power = N >= 1024 && N <= 131072 && (N & (N - 1)) === 0;
  if (!power || r < 1 || r > 16 || p < 1 || p > 4 || salt.length < 8 || hash.length < 16 || hash.length > 64) return null;
  return { N, r, p, salt, hash };
}

/** Tên đăng nhập không có thì so với mã băm này, để thời gian trả lời không lộ tên nào đúng. */
export const NOBODY: PasswordHash = { ...DEFAULTS, salt: randomBytes(16), hash: randomBytes(32) };

export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  return timingSafeEqual(await derive(password, stored.salt, stored.hash.length, stored), stored.hash);
}
