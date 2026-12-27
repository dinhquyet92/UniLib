import { decryptPage, KeyRing, type WrappedKey } from '@unilib/storage';
import sharp from 'sharp';
import type { PageGrant } from './api.js';

/** DEK chỉ nằm trong bộ nhớ chừng này, rồi mở lại từ khoá đã bọc: thu hồi khoá có hiệu lực trong chừng đó. */
const DEK_TTL_MS = 60_000;
const DEK_MAX_ENTRIES = 500;
/** Ảnh một trang do worker dựng rộng 1240 px; chừng này là dư cho ảnh bất thường mà vẫn chặn bom giải nén. */
const MAX_PIXELS = 40_000_000;

sharp.cache(false); // không giữ ảnh đã giải mã trong bộ đệm của thư viện

/** Bộ nhớ ngắn hạn cho khoá dữ liệu đã mở, theo tệp và phiên bản KEK, có trần số mục. */
export class DekCache {
  private readonly entries = new Map<string, { readonly dek: Buffer; readonly expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  get(key: string): Buffer | null {
    const found = this.entries.get(key);
    if (!found) return null;
    if (found.expiresAt <= this.now()) {
      this.drop(key);
      return null;
    }
    return found.dek;
  }

  set(key: string, dek: Buffer): void {
    if (this.entries.size >= DEK_MAX_ENTRIES) {
      for (const [name, { expiresAt }] of this.entries) if (expiresAt <= this.now()) this.drop(name);
      // Vẫn đầy: bỏ mục cũ nhất (Map giữ thứ tự thêm vào).
      while (this.entries.size >= DEK_MAX_ENTRIES) this.drop(this.entries.keys().next().value as string);
    }
    this.entries.set(key, { dek, expiresAt: this.now() + DEK_TTL_MS });
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) this.drop(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private drop(key: string): void {
    this.entries.get(key)?.dek.fill(0);
    this.entries.delete(key);
  }
}

/** Nạp KEK một lần từ thư mục bí mật, ở lần cần đầu tiên. Lỗi thì lần sau thử lại. */
export class Keys {
  private ring: Promise<KeyRing> | null = null;
  private readonly cache = new DekCache();

  constructor(private readonly secretsDir: string, ring?: KeyRing) {
    if (ring) this.ring = Promise.resolve(ring);
  }

  async dek(grant: PageGrant): Promise<Buffer> {
    const name = `${grant.fileId}:${grant.kekVersion}`;
    const cached = this.cache.get(name);
    if (cached) return cached;
    this.ring ??= KeyRing.load(this.secretsDir).catch((error: unknown) => {
      this.ring = null;
      throw error;
    });
    const key: WrappedKey = {
      kekVersion: grant.kekVersion, nonce: Buffer.from(grant.nonce, 'base64'), wrapped: Buffer.from(grant.wrapped, 'base64'),
    };
    const dek = (await this.ring).unwrap(grant.tenantId, grant.fileId, key);
    this.cache.set(name, dek);
    return dek;
  }

  get cached(): number {
    return this.cache.size;
  }
}

/** Giải mã khối trang (ném ContentCryptoError nếu hỏng) rồi đóng dấu theo bạn đọc. Không ghi gì ra đĩa. */
export async function openPage(keys: Keys, grant: PageGrant, page: number, block: Buffer): Promise<{ image: Buffer; width: number; height: number }> {
  const plain = decryptPage(await keys.dek(grant), grant.fileId, page, block);
  return stamp(plain, grant.watermark);
}

const escapeXml = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Chữ chéo mờ phủ cả trang cộng một dải chân trang đọc được. Mỗi bạn đọc một dấu khác nên mỗi ảnh khác nhau
 * từng điểm ảnh, ảnh rò rỉ truy ngược được về người đọc và thời điểm.
 */
export async function stamp(webp: Buffer, watermark: string): Promise<{ image: Buffer; width: number; height: number }> {
  const source = sharp(webp, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
  const { width, height } = await source.metadata();
  if (!width || !height) throw new Error('Ảnh trang không có kích thước');
  const text = escapeXml(watermark);
  const size = Math.max(12, Math.round(width * 0.026));
  const tileW = Math.round(text.length * size * 0.62 + size * 3);
  const tileH = Math.round(size * 5);
  const footer = Math.round(size * 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<defs><pattern id="w" width="${tileW}" height="${tileH}" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)">
<g font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="${size}" font-weight="bold" fill="#000" fill-opacity="0.12">
<text x="0" y="${size * 1.5}">${text}</text><text x="${tileW / 2}" y="${size * 4}">${text}</text></g></pattern></defs>
<rect width="${width}" height="${height}" fill="url(#w)"/>
<rect y="${height - footer}" width="${width}" height="${footer}" fill="#fff" fill-opacity="0.82"/>
<text x="${Math.round(size * 0.6)}" y="${height - Math.round(footer * 0.34)}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="${Math.round(size * 0.85)}" fill="#222">${text}</text>
</svg>`;
  const image = await source.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).webp({ quality: 78 }).toBuffer();
  return { image, width, height };
}
