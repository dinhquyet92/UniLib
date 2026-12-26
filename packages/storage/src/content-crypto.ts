import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Mã hoá phong bì cho ảnh trang (docs/dac-ta/bao-ve-noi-dung.md, mục 4.1).
 * KEK (khoá bọc) nằm ở thư mục bí mật của worker và media-gateway, API không có.
 * DEK (khoá dữ liệu) riêng cho từng tệp, được bọc bằng KEK. Mỗi trang mã hoá bằng DEK, AES-256-GCM.
 */
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK_VERSION = 1;
const KEK_FILE = /^content-kek-(\d{1,6})\.key$/;

export interface WrappedKey {
  readonly kekVersion: number;
  readonly nonce: Buffer;
  /** Khoá 32 byte đã mã hoá cộng tag 16 byte: 48 byte. */
  readonly wrapped: Buffer;
}

/** Lỗi giải mã: khoá sai, khối bị sửa hay ghép nhầm trang. Không kèm nội dung. */
export class ContentCryptoError extends Error {}

const wrapAad = (tenantId: string, fileId: string) => Buffer.from(`dek:${tenantId}:${fileId}`);
const pageAad = (fileId: string, page: number) => Buffer.from(`page:${fileId}:${page}`);

function seal(key: Buffer, nonce: Buffer, aad: Buffer, plain: Buffer): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]);
}

function unseal(key: Buffer, nonce: Buffer, aad: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < TAG_BYTES) throw new ContentCryptoError('Khối quá ngắn');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new ContentCryptoError('Không giải mã được');
  }
}

/** Các phiên bản KEK trong thư mục bí mật: `content-kek-<phiên bản>.key`, đúng 32 byte nhị phân. */
export class KeyRing {
  private readonly keys = new Map<number, Buffer>();

  constructor(keys: ReadonlyMap<number, Buffer>) {
    for (const [version, key] of keys) {
      if (key.length !== KEY_BYTES) throw new ContentCryptoError(`KEK phiên bản ${version} không đủ ${KEY_BYTES} byte`);
      this.keys.set(version, key);
    }
    if (this.keys.size === 0) throw new ContentCryptoError('Chưa có KEK nào');
  }

  static async load(secretsDir: string): Promise<KeyRing> {
    const found = new Map<number, Buffer>();
    for (const name of await readdir(secretsDir)) {
      const version = KEK_FILE.exec(name)?.[1];
      if (version) found.set(Number(version), await readFile(join(secretsDir, name)));
    }
    return new KeyRing(found);
  }

  /** Phiên bản mới nhất, dùng để bọc khoá mới. */
  get current(): number {
    return Math.max(...this.keys.keys());
  }

  /** Sinh DEK mới và bọc bằng KEK mới nhất. */
  newDek(tenantId: string, fileId: string): { readonly dek: Buffer; readonly wrapped: WrappedKey } {
    const dek = randomBytes(KEY_BYTES);
    return { dek, wrapped: this.wrap(tenantId, fileId, dek) };
  }

  wrap(tenantId: string, fileId: string, dek: Buffer, version = this.current): WrappedKey {
    const nonce = randomBytes(NONCE_BYTES);
    return { kekVersion: version, nonce, wrapped: seal(this.kek(version), nonce, wrapAad(tenantId, fileId), dek) };
  }

  unwrap(tenantId: string, fileId: string, key: WrappedKey): Buffer {
    return unseal(this.kek(key.kekVersion), key.nonce, wrapAad(tenantId, fileId), key.wrapped);
  }

  /** Xoay KEK: bọc lại DEK bằng phiên bản mới nhất, không đụng tới các khối ảnh. */
  rewrap(tenantId: string, fileId: string, key: WrappedKey): WrappedKey {
    return this.wrap(tenantId, fileId, this.unwrap(tenantId, fileId, key));
  }

  private kek(version: number): Buffer {
    const key = this.keys.get(version);
    if (!key) throw new ContentCryptoError(`Không có KEK phiên bản ${version}`);
    return key;
  }
}

/** Khối: [1 byte phiên bản][12 byte nonce][bản mã][tag 16 byte]. Nonce ngẫu nhiên mỗi khối; AAD buộc khối vào đúng tệp và trang. */
export function encryptPage(dek: Buffer, fileId: string, page: number, plain: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  return Buffer.concat([Buffer.from([BLOCK_VERSION]), nonce, seal(dek, nonce, pageAad(fileId, page), plain)]);
}

export function decryptPage(dek: Buffer, fileId: string, page: number, block: Buffer): Buffer {
  if (block.length < 1 + NONCE_BYTES + TAG_BYTES || block[0] !== BLOCK_VERSION) throw new ContentCryptoError('Khối không hợp lệ');
  return unseal(dek, block.subarray(1, 1 + NONCE_BYTES), pageAad(fileId, page), block.subarray(1 + NONCE_BYTES));
}
