import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ContentCryptoError } from './content-crypto.js';

/**
 * Khoá đệm cho đọc offline (docs/dac-ta/doc-offline.md, mục 4). Khoá chính nằm ở thư mục bí mật của
 * media-gateway, API không có. Khoá của từng (trường, bạn đọc, thiết bị, tệp) được tính ra bằng HKDF chứ không lưu.
 */
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK_VERSION = 1;
const CHALLENGE_SECONDS = 60;
const CACHE_FILE = /^content-cache-(\d{1,6})\.key$/;

export class CacheKeyRing {
  private readonly keys = new Map<number, Buffer>();

  constructor(keys: ReadonlyMap<number, Buffer>) {
    for (const [version, key] of keys) {
      if (key.length !== KEY_BYTES) throw new ContentCryptoError(`Khoá đệm phiên bản ${version} không đủ ${KEY_BYTES} byte`);
      this.keys.set(version, key);
    }
    if (this.keys.size === 0) throw new ContentCryptoError('Chưa có khoá đệm nào');
  }

  /** Thư mục không có tệp `content-cache-<phiên bản>.key` nào thì ném lỗi: nơi gọi coi là tính năng chưa bật. */
  static async load(secretsDir: string): Promise<CacheKeyRing> {
    const found = new Map<number, Buffer>();
    for (const name of await readdir(secretsDir)) {
      const version = CACHE_FILE.exec(name)?.[1];
      if (version) found.set(Number(version), await readFile(join(secretsDir, name)));
    }
    return new CacheKeyRing(found);
  }

  get current(): number {
    return Math.max(...this.keys.keys());
  }

  /** Khoá AES-256 của một bạn đọc trên một thiết bị cho một tệp trang. */
  derive(tenantId: string, personId: string, deviceId: string, fileId: string, version = this.current): Buffer {
    return Buffer.from(hkdfSync('sha256', this.master(version), Buffer.alloc(0), `unilib-cache|${tenantId}|${personId}|${deviceId}|${fileId}`, KEY_BYTES));
  }

  /** Thử thách mở khoá không lưu trạng thái: `<giờ giây>.<HMAC>`. Hết hạn sau 60 giây. */
  challenge(nowMs = Date.now()): string {
    const at = Math.floor(nowMs / 1000);
    return `${at}.${this.mac(this.current, String(at))}`;
  }

  checkChallenge(nonce: string, nowMs = Date.now()): boolean {
    const [at, mac] = nonce.split('.');
    if (!at || !mac || !/^\d{1,12}$/.test(at)) return false;
    const age = nowMs / 1000 - Number(at);
    if (age < -5 || age > CHALLENGE_SECONDS) return false;
    return [...this.keys.keys()].some((version) => {
      const want = Buffer.from(this.mac(version, at));
      const got = Buffer.from(mac);
      return want.length === got.length && timingSafeEqual(want, got);
    });
  }

  private mac(version: number, text: string): string {
    return createHmac('sha256', this.master(version)).update(`challenge|${text}`).digest('base64url');
  }

  private master(version: number): Buffer {
    const key = this.keys.get(version);
    if (!key) throw new ContentCryptoError(`Không có khoá đệm phiên bản ${version}`);
    return key;
  }
}

const cacheAad = (fileId: string, page: number, deviceId: string) => Buffer.from(`cache:${fileId}:${page}:${deviceId}`);

/** Khối: [1 byte phiên bản][12 byte nonce][bản mã][tag 16 byte]. AAD buộc khối vào đúng tệp, trang và thiết bị. */
export function encryptCacheBlock(key: Buffer, fileId: string, page: number, deviceId: string, plain: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(cacheAad(fileId, page, deviceId));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([BLOCK_VERSION]), nonce, body, cipher.getAuthTag()]);
}

/** Dùng cho bài thử; trình duyệt tự giải mã bằng WebCrypto. */
export function decryptCacheBlock(key: Buffer, fileId: string, page: number, deviceId: string, block: Buffer): Buffer {
  if (block.length < 1 + NONCE_BYTES + TAG_BYTES || block[0] !== BLOCK_VERSION) throw new ContentCryptoError('Khối không hợp lệ');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, block.subarray(1, 1 + NONCE_BYTES));
    decipher.setAAD(cacheAad(fileId, page, deviceId));
    decipher.setAuthTag(block.subarray(block.length - TAG_BYTES));
    return Buffer.concat([decipher.update(block.subarray(1 + NONCE_BYTES, block.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new ContentCryptoError('Không giải mã được');
  }
}
